use reqwest::{
    header::{AUTHORIZATION, LOCATION},
    Client,
};
use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf, time::Duration};
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};
use tokio::sync::{mpsc, Mutex};
use url::Url;

const ONVIO: &str = "https://onvio.com.br/";
const API: &str = "https://api.gestta.com.br";
const LOGIN: &str = "onvio-login";
#[cfg(target_os = "macos")]
const ONVIO_USER_AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36";
#[cfg(not(target_os = "macos"))]
const ONVIO_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.3856.62 Safari/537.36 Edg/146.0.3856.62";
struct Session {
    client: Client,
    file: PathBuf,
    auth: Mutex<Option<crate::redirect::RedirectAuth>>,
}
#[derive(Serialize)]
struct Failure {
    status: u16,
    message: String,
}
impl Failure {
    fn new(status: u16, message: &str) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }
    fn network(_: reqwest::Error) -> Self {
        Self::new(
            503,
            "Não foi possível acessar o serviço. Verifique a conexão.",
        )
    }
    fn disk(_: std::io::Error) -> Self {
        Self::new(
            500,
            "Não foi possível acessar a sessão no perfil do usuário.",
        )
    }
}
type Result<T> = std::result::Result<T, Failure>;

// Mesmo SSO do Gestta App + troca para o Messenger:
// sessão Onvio -> JWT de SSO -> JWT Gestta Core -> JWT Gestta Messenger.
// O cliente não segue os redirects, que contêm os tokens na URL de destino.
async fn exchange(client: &Client, uds: &str) -> Result<crate::redirect::RedirectAuth> {
    #[derive(Deserialize)]
    struct Grant {
        token: String,
    }
    let response = client
        .post("https://onvio.com.br/api/security/v1/jwt/sessions")
        .header(AUTHORIZATION, format!("UDSLongToken {uds}"))
        .send()
        .await
        .map_err(Failure::network)?;
    if response.status() != 201 {
        return Err(Failure::new(
            response.status().as_u16(),
            "O Onvio não confirmou a sessão.",
        ));
    }
    let grant: Grant = response
        .json()
        .await
        .map_err(|_| Failure::new(502, "Resposta de autenticação do Onvio incompleta."))?;
    let mut redirect = Url::parse("https://api.gestta.com.br/dominio/auth/redirect").unwrap();
    redirect.query_pairs_mut().append_pair("token", &grant.token);
    let response = client
        .get(redirect)
        .send()
        .await
        .map_err(Failure::network)?;
    let location = response
        .headers()
        .get(LOCATION)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| Failure::new(502, "O Gestta não confirmou o redirecionamento de login."))?;
    let core_jwt = crate::redirect::extract_gestta_jwt_from_location(location)
        .map_err(|m| Failure::new(502, &m))?;
    let core_token_raw = core_jwt
        .strip_prefix("JWT ")
        .or_else(|| core_jwt.strip_prefix("jwt "))
        .unwrap_or(&core_jwt)
        .trim();

    let mut messenger_redirect =
        Url::parse("https://api.gestta.com.br/messenger-admin/auth/redirect").unwrap();
    messenger_redirect
        .query_pairs_mut()
        .append_pair("token", core_token_raw);
    let response = client
        .get(messenger_redirect)
        .send()
        .await
        .map_err(Failure::network)?;
    let location = response
        .headers()
        .get(LOCATION)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| {
            Failure::new(502, "O Messenger não confirmou o redirecionamento de login.")
        })?;
    crate::redirect::extract_messenger_auth_from_location(location)
        .map_err(|(status, msg)| Failure::new(status, &msg))
}

#[tauri::command]
fn has_session(state: State<'_, Session>) -> bool {
    state.file.is_file()
}

async fn finish_login(
    app: &AppHandle,
    state: &Session,
    window: &tauri::WebviewWindow,
) -> Result<()> {
    let portal = Url::parse(ONVIO).unwrap();
    for _ in 0..600 {
        if app.get_webview_window(LOGIN).is_none() {
            return Err(Failure::new(
                499,
                "Login encerrado. Você pode entrar novamente.",
            ));
        }
        // Login dedicado, limitado à origem do portal e aos nomes usados pelo Gestta.
        let cookies = window.cookies_for_url(portal.clone()).unwrap_or_default();
        let mut uds = cookies
            .iter()
            .find(|c| matches!(c.name(), "UDSLongToken" | "onvio-uds-token"))
            .map(|c| c.value().to_owned());
        if uds.is_none()
            && window.url().is_ok_and(|url| {
                url.scheme() == "https"
                    && url
                        .host_str()
                        .is_some_and(|h| h == "onvio.com.br" || h.ends_with(".onvio.com.br"))
            })
        {
            let (send, mut receive) = mpsc::channel(1);
            let js = r#"location.protocol === 'https:' && /(^|\.)onvio\.com\.br$/.test(location.hostname) ? localStorage.getItem('onvio-uds-token') : null"#;
            if window
                .eval_with_callback(js, move |json| {
                    let _ = send.try_send(json);
                })
                .is_ok()
            {
                if let Ok(Some(json)) =
                    tokio::time::timeout(Duration::from_secs(2), receive.recv()).await
                {
                    uds = serde_json::from_str::<String>(&json).ok();
                }
            }
        }
        if let Some(value) = uds
            .as_deref()
            .map(|s| s.trim().trim_matches('"'))
            .filter(|s| !s.is_empty())
        {
            let mut last_err = None;
            let mut exchanged = None;
            for attempt in 0..3 {
                if attempt > 0 {
                    tokio::time::sleep(Duration::from_millis(1500)).await;
                }
                if app.get_webview_window(LOGIN).is_none() {
                    return Err(Failure::new(499, "Login encerrado."));
                }
                match exchange(&state.client, value).await {
                    Ok(auth) => {
                        exchanged = Some(auth);
                        break;
                    }
                    Err(err) => {
                        last_err = Some(err);
                    }
                }
            }
            let auth = match exchanged {
                Some(auth) => auth,
                None => return Err(last_err.unwrap()),
            };
            if app.get_webview_window(LOGIN).is_none() {
                return Err(Failure::new(499, "Login encerrado."));
            }
            let mut current = state.auth.lock().await;
            crate::vault::save(&state.file, value).map_err(Failure::disk)?;
            *current = Some(auth);
            return Ok(());
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    Err(Failure::new(
        408,
        "O tempo para concluir o login terminou. Entre novamente.",
    ))
}
#[tauri::command]
async fn open_onvio_login(app: AppHandle, state: State<'_, Session>) -> Result<()> {
    if let Some(w) = app.get_webview_window(LOGIN) {
        let _ = w.set_focus();
        return Err(Failure::new(409, "Conclua o login na janela do Onvio."));
    }
    let window = WebviewWindowBuilder::new(
        &app,
        LOGIN,
        WebviewUrl::External(Url::parse(ONVIO).unwrap()),
    )
    .title("ContábilPulse · Login Onvio")
    .inner_size(1120., 780.)
    .center()
    .incognito(true)
    .user_agent(ONVIO_USER_AGENT)
    .build()
    .map_err(|_| Failure::new(500, "Não foi possível abrir a janela do Onvio."))?;
    let result = finish_login(&app, &state, &window).await;
    let _ = window.close();
    result
}
#[tauri::command]
async fn sign_out(state: State<'_, Session>, web: State<'_, crate::web::WebState>) -> Result<()> {
    let mut current = state.auth.lock().await;
    match fs::remove_file(&state.file) {
        Ok(()) => (),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
        Err(e) => return Err(Failure::disk(e)),
    }
    *current = None;
    web.clear().await;
    Ok(())
}
#[tauri::command]
async fn publish_web_snapshot(
    snapshot: serde_json::Value,
    web: State<'_, crate::web::WebState>,
) -> Result<()> {
    web.publish(snapshot)
        .await
        .map_err(|msg| Failure::new(413, &msg))
}
fn allowed(path: &str) -> bool {
    if matches!(
        path,
        "/messenger-admin/auth/me"
            | "/attendance-core/conversation/attendance/all"
            | "/messenger-admin/company/department"
            | "/messenger-admin/company/department?limit=200"
            | "/messenger-admin/company/user"
            | "/messenger-admin/company/user?active=true&limit=200"
    ) {
        return true;
    }
    let Some((id, page)) = path
        .strip_prefix("/attendance-core/conversation/")
        .and_then(|p| p.split_once("/message?page="))
    else {
        return false;
    };
    !id.is_empty()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        && page
            .strip_suffix("&limit=30")
            .and_then(|s| s.parse::<u32>().ok())
            .is_some_and(|n| n > 0)
}
#[tauri::command]
async fn messenger_read(path: String, state: State<'_, Session>) -> Result<serde_json::Value> {
    if !allowed(&path) {
        return Err(Failure::new(400, "Consulta desconhecida."));
    }
    let mut session = state.auth.lock().await;
    for attempt in 0..2 {
        if session.is_none() {
            let uds = crate::vault::read(&state.file)
                .map_err(|_| Failure::new(401, "Entre novamente no Onvio."))?;
            *session = Some(exchange(&state.client, &uds).await?);
        }
        let auth = session.as_ref().unwrap();
        let mut request = state
            .client
            .get(format!("{API}{path}"))
            .header(AUTHORIZATION, &auth.jwt);
        if let Some(ref env) = auth.onvio_env {
            request = request.header("X-Onvio-Env", env);
        }
        let response = request.send().await.map_err(Failure::network)?;
        if response.status() == 401 && attempt == 0 {
            *session = None;
            continue;
        }
        if response.status() == 401 {
            return Err(Failure::new(401, "Sessão expirada. Entre novamente no Onvio."));
        }
        if !response.status().is_success() {
            let status = response.status().as_u16();
            return Err(Failure::new(
                status,
                &format!("O Messenger não concluiu a consulta (HTTP {status})."),
            ));
        }
        return response
            .json()
            .await
            .map_err(|_| Failure::new(502, "O Messenger retornou dados em formato desconhecido."));
    }
    Err(Failure::new(401, "Sessão expirada. Entre novamente no Onvio."))
}
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let dir = app.path().app_local_data_dir()?;
            fs::create_dir_all(&dir)?;
            let client = Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(30))
                .connect_timeout(Duration::from_secs(15))
                .build()?;
            let web_state = crate::web::WebState::new();
            app.manage(web_state.clone());
            tauri::async_runtime::spawn(crate::web::serve(app.handle().clone(), web_state));
            app.manage(Session {
                client,
                file: dir.join("session.bin"),
                auth: Mutex::new(None),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            has_session,
            open_onvio_login,
            sign_out,
            messenger_read,
            publish_web_snapshot
        ])
        .run(tauri::generate_context!())
        .expect("Falha ao iniciar o ContábilPulse");
}

#[cfg(test)]
mod tests {
    use super::allowed;
    #[test]
    fn only_messenger_read_routes_are_exposed() {
        assert!(allowed("/messenger-admin/auth/me"));
        assert!(allowed("/attendance-core/conversation/attendance/all"));
        assert!(allowed("/messenger-admin/company/department"));
        assert!(allowed("/messenger-admin/company/department?limit=200"));
        assert!(allowed("/messenger-admin/company/user"));
        assert!(allowed("/messenger-admin/company/user?active=true&limit=200"));
        assert!(allowed(
            "/attendance-core/conversation/sample-id/message?page=1&limit=30"
        ));
        for invalid in [
            "/attendance-core/conversation/../message?page=1&limit=30",
            "/attendance-core/conversation/sample/seen",
            "/messenger-admin/company/user/123",
            "/messenger-admin/company/department/../user",
            "https://api.gestta.com.br/messenger-admin/auth/me",
            "/attendance-core/conversation/sample/message?page=0&limit=30",
        ] {
            assert!(!allowed(invalid));
        }
    }
}
