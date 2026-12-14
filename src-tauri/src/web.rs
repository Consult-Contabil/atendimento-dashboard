use serde_json::{json, Value};
use std::{
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::AppHandle;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::RwLock,
};

const DEFAULT_PORT: u16 = 4318;
const MAX_SNAPSHOT_BYTES: usize = 4 * 1024 * 1024;
const MAX_REQUEST_BYTES: usize = 8 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

const CSP_HEADER: &str = "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

#[derive(Default)]
struct WebSnapshot {
    snapshot: Option<Value>,
    published_at: Option<u64>,
}

#[derive(Clone, Default)]
pub struct WebState {
    inner: Arc<RwLock<WebSnapshot>>,
}

impl WebState {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn publish(&self, snapshot: Value) -> Result<(), String> {
        let size = serde_json::to_vec(&snapshot)
            .map(|bytes| bytes.len())
            .map_err(|_| "Snapshot inválido.".to_string())?;
        if size > MAX_SNAPSHOT_BYTES {
            return Err("Snapshot excede o limite de tamanho permitido.".to_string());
        }
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        let mut guard = self.inner.write().await;
        guard.snapshot = Some(snapshot);
        guard.published_at = Some(now_ms);
        Ok(())
    }

    pub async fn clear(&self) {
        let mut guard = self.inner.write().await;
        guard.snapshot = None;
        guard.published_at = None;
    }

    pub async fn snapshot_payload(&self) -> Value {
        let guard = self.inner.read().await;
        json!({
            "ready": guard.snapshot.is_some(),
            "publishedAt": guard.published_at,
            "snapshot": guard.snapshot,
        })
    }

    pub async fn health_payload(&self) -> Value {
        let guard = self.inner.read().await;
        json!({
            "ok": true,
            "hasSnapshot": guard.snapshot.is_some(),
            "publishedAt": guard.published_at,
        })
    }
}

pub struct HttpResponse {
    status: u16,
    reason: &'static str,
    content_type: &'static str,
    cache_control: &'static str,
    allow: Option<&'static str>,
    body: Vec<u8>,
    head_only: bool,
}

impl HttpResponse {
    fn text(status: u16, reason: &'static str, message: &str, head_only: bool) -> Self {
        Self {
            status,
            reason,
            content_type: "text/plain; charset=utf-8",
            cache_control: "no-store",
            allow: None,
            body: message.as_bytes().to_vec(),
            head_only,
        }
    }

    fn json(value: &Value, head_only: bool) -> Self {
        let body = serde_json::to_vec(value).unwrap_or_else(|_| b"{}".to_vec());
        Self {
            status: 200,
            reason: "OK",
            content_type: "application/json; charset=utf-8",
            cache_control: "no-store",
            allow: None,
            body,
            head_only,
        }
    }

    fn to_bytes(&self) -> Vec<u8> {
        let mut head = format!(
            "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: {}\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nX-Frame-Options: DENY\r\nContent-Security-Policy: {}\r\nConnection: close\r\n",
            self.status,
            self.reason,
            self.content_type,
            self.body.len(),
            self.cache_control,
            CSP_HEADER,
        );
        if let Some(allow) = self.allow {
            head.push_str(&format!("Allow: {allow}\r\n"));
        }
        head.push_str("\r\n");

        let mut out = head.into_bytes();
        if !self.head_only {
            out.extend_from_slice(&self.body);
        }
        out
    }
}

fn is_valid_asset_subpath(rest: &str) -> bool {
    if rest.is_empty() || rest.starts_with('/') || rest.ends_with('/') {
        return false;
    }
    if rest == "messenger.mjs" {
        return false;
    }
    for segment in rest.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            return false;
        }
        if !segment
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        {
            return false;
        }
    }
    true
}

fn mime_type_for(path: &str) -> &'static str {
    let ext = path.rsplit('.').next().unwrap_or("");
    if ext.eq_ignore_ascii_case("css") {
        "text/css; charset=utf-8"
    } else if ext.eq_ignore_ascii_case("js") || ext.eq_ignore_ascii_case("mjs") {
        "application/javascript; charset=utf-8"
    } else if ext.eq_ignore_ascii_case("html") {
        "text/html; charset=utf-8"
    } else if ext.eq_ignore_ascii_case("woff2") {
        "font/woff2"
    } else if ext.eq_ignore_ascii_case("woff") {
        "font/woff"
    } else if ext.eq_ignore_ascii_case("ttf") {
        "font/ttf"
    } else if ext.eq_ignore_ascii_case("svg") {
        "image/svg+xml"
    } else if ext.eq_ignore_ascii_case("png") {
        "image/png"
    } else if ext.eq_ignore_ascii_case("ico") {
        "image/x-icon"
    } else if ext.eq_ignore_ascii_case("json") {
        "application/json; charset=utf-8"
    } else {
        "application/octet-stream"
    }
}

pub async fn route_request<F>(request_text: &str, state: &WebState, lookup: F) -> HttpResponse
where
    F: Fn(&str) -> Option<Vec<u8>>,
{
    let Some(first_line) = request_text.lines().next() else {
        return HttpResponse::text(400, "Bad Request", "Requisição inválida.", false);
    };
    let mut parts = first_line.split_whitespace();
    let (Some(method), Some(target), Some(version)) = (parts.next(), parts.next(), parts.next())
    else {
        return HttpResponse::text(400, "Bad Request", "Requisição inválida.", false);
    };
    if parts.next().is_some() || !version.starts_with("HTTP/1.") {
        return HttpResponse::text(400, "Bad Request", "Requisição inválida.", false);
    }

    let head_only = match method {
        "GET" => false,
        "HEAD" => true,
        _ => {
            let mut resp = HttpResponse::text(
                405,
                "Method Not Allowed",
                "Método não permitido.",
                false,
            );
            resp.allow = Some("GET, HEAD");
            return resp;
        }
    };

    let path = target.split('?').next().unwrap_or(target);
    match path {
        "/health" => HttpResponse::json(&state.health_payload().await, head_only),
        "/api/snapshot" => HttpResponse::json(&state.snapshot_payload().await, head_only),
        "/" | "/index.html" => match lookup("/index.html") {
            Some(body) => HttpResponse {
                status: 200,
                reason: "OK",
                content_type: "text/html; charset=utf-8",
                cache_control: "no-store",
                allow: None,
                body,
                head_only,
            },
            None => HttpResponse::text(404, "Not Found", "Página não encontrada.", head_only),
        },
        _ => {
            let Some(rest) = path.strip_prefix("/assets/") else {
                return HttpResponse::text(404, "Not Found", "Recurso não encontrado.", head_only);
            };
            if !is_valid_asset_subpath(rest) {
                return HttpResponse::text(404, "Not Found", "Recurso não encontrado.", head_only);
            }
            let asset_key = format!("/assets/{rest}");
            match lookup(&asset_key) {
                Some(body) => HttpResponse {
                    status: 200,
                    reason: "OK",
                    content_type: mime_type_for(rest),
                    cache_control: "public, max-age=300",
                    allow: None,
                    body,
                    head_only,
                },
                None => HttpResponse::text(404, "Not Found", "Recurso não encontrado.", head_only),
            }
        }
    }
}

fn resolve_tauri_asset(app: &AppHandle, path: &str) -> Option<Vec<u8>> {
    let resolver = app.asset_resolver();
    resolver
        .get(path.to_string())
        .or_else(|| {
            path.strip_prefix('/')
                .and_then(|trimmed| resolver.get(trimmed.to_string()))
        })
        .map(|asset| asset.bytes)
}

async fn handle_connection(mut stream: TcpStream, app: AppHandle, state: WebState) {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];

    let read_result = tokio::time::timeout(REQUEST_TIMEOUT, async {
        loop {
            let n = stream.read(&mut chunk).await?;
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&chunk[..n]);
            if buf.windows(4).any(|w| w == b"\r\n\r\n") || buf.len() >= MAX_REQUEST_BYTES {
                break;
            }
        }
        Ok::<(), std::io::Error>(())
    })
    .await;

    let response = match read_result {
        Ok(Ok(())) if !buf.is_empty() => {
            let text = String::from_utf8_lossy(&buf);
            route_request(&text, &state, |path| resolve_tauri_asset(&app, path)).await
        }
        Ok(Ok(())) => return,
        _ => HttpResponse::text(400, "Bad Request", "Tempo esgotado na leitura.", false),
    };

    let _ = stream.write_all(&response.to_bytes()).await;
    let _ = stream.shutdown().await;
}

pub async fn serve(app: AppHandle, state: WebState) {
    let port = std::env::var("CONTABILPULSE_WEB_PORT")
        .ok()
        .and_then(|s| s.parse::<u16>().ok())
        .filter(|&p| p > 0)
        .unwrap_or(DEFAULT_PORT);

    let listener = match TcpListener::bind(("127.0.0.1", port)).await {
        Ok(listener) => listener,
        Err(err) => {
            eprintln!("Aviso: servidor web local não pôde iniciar em 127.0.0.1:{port}: {err}");
            return;
        }
    };

    loop {
        match listener.accept().await {
            Ok((stream, _)) => {
                let app_handle = app.clone();
                let web_state = state.clone();
                tauri::async_runtime::spawn(async move {
                    handle_connection(stream, app_handle, web_state).await;
                });
            }
            Err(err) => {
                eprintln!("Aviso: erro ao aceitar conexão web local: {err}");
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mock_lookup(path: &str) -> Option<Vec<u8>> {
        match path {
            "/index.html" => Some(b"<html><body>ok</body></html>".to_vec()),
            "/assets/dashboard.css" => Some(b"body{}".to_vec()),
            "/assets/messenger.mjs" => Some(b"// secret".to_vec()),
            "/assets/fonts/dm-sans.woff2" => Some(b"font".to_vec()),
            _ => None,
        }
    }

    #[test]
    fn rejects_non_get_methods_with_405() {
        tauri::async_runtime::block_on(async {
            let state = WebState::new();
            for req in [
                "POST /api/snapshot HTTP/1.1\r\nHost: localhost\r\n\r\n",
                "DELETE /health HTTP/1.1\r\nHost: localhost\r\n\r\n",
            ] {
                let resp = route_request(req, &state, mock_lookup).await;
                assert_eq!(resp.status, 405);
                assert_eq!(resp.allow, Some("GET, HEAD"));
            }
        });
    }

    #[test]
    fn blocks_traversal_and_messenger_mjs() {
        tauri::async_runtime::block_on(async {
            let state = WebState::new();
            for target in [
                "/assets/../index.html",
                "/assets/..%2findex.html",
                "/assets/messenger.mjs",
                "/assets/messenger.mjs?v=1",
                "/assets//dashboard.css",
                "/unknown",
            ] {
                let req = format!("GET {target} HTTP/1.1\r\nHost: localhost\r\n\r\n");
                let resp = route_request(&req, &state, mock_lookup).await;
                assert_eq!(resp.status, 404, "expected 404 for {target}");
            }
        });
    }

    #[test]
    fn serves_assets_health_and_snapshot_lifecycle() {
        tauri::async_runtime::block_on(async {
            let state = WebState::new();

            let index = route_request("GET / HTTP/1.1\r\nHost: localhost\r\n\r\n", &state, mock_lookup).await;
            assert_eq!(index.status, 200);
            assert_eq!(index.content_type, "text/html; charset=utf-8");

            let css = route_request(
                "GET /assets/dashboard.css HTTP/1.1\r\nHost: localhost\r\n\r\n",
                &state,
                mock_lookup,
            )
            .await;
            assert_eq!(css.status, 200);
            assert_eq!(css.content_type, "text/css; charset=utf-8");

            let head_css = route_request(
                "HEAD /assets/dashboard.css HTTP/1.1\r\nHost: localhost\r\n\r\n",
                &state,
                mock_lookup,
            )
            .await;
            assert_eq!(head_css.status, 200);
            let raw_head = String::from_utf8(head_css.to_bytes()).unwrap();
            assert!(raw_head.contains("Content-Length: 6"));
            assert!(raw_head.ends_with("\r\n\r\n"));

            let empty_snap = route_request(
                "GET /api/snapshot HTTP/1.1\r\nHost: localhost\r\n\r\n",
                &state,
                mock_lookup,
            )
            .await;
            let empty_json: Value = serde_json::from_slice(&empty_snap.body).unwrap();
            assert_eq!(empty_json["ready"], false);
            assert!(empty_json["snapshot"].is_null());

            state
                .publish(json!({"asOf": "2026-12-10T12:00:00Z", "rows": []}))
                .await
                .unwrap();

            let health = route_request(
                "GET /health HTTP/1.1\r\nHost: localhost\r\n\r\n",
                &state,
                mock_lookup,
            )
            .await;
            let health_json: Value = serde_json::from_slice(&health.body).unwrap();
            assert_eq!(health_json["ok"], true);
            assert_eq!(health_json["hasSnapshot"], true);

            let populated_snap = route_request(
                "GET /api/snapshot HTTP/1.1\r\nHost: localhost\r\n\r\n",
                &state,
                mock_lookup,
            )
            .await;
            let pop_json: Value = serde_json::from_slice(&populated_snap.body).unwrap();
            assert_eq!(pop_json["ready"], true);
            assert_eq!(pop_json["snapshot"]["asOf"], "2026-12-10T12:00:00Z");

            state.clear().await;
            let cleared_snap = route_request(
                "GET /api/snapshot HTTP/1.1\r\nHost: localhost\r\n\r\n",
                &state,
                mock_lookup,
            )
            .await;
            let cleared_json: Value = serde_json::from_slice(&cleared_snap.body).unwrap();
            assert_eq!(cleared_json["ready"], false);
        });
    }

    #[test]
    fn rejects_oversized_snapshot() {
        tauri::async_runtime::block_on(async {
            let state = WebState::new();
            let big = "a".repeat(MAX_SNAPSHOT_BYTES + 100);
            let err = state.publish(json!({ "blob": big })).await.unwrap_err();
            assert!(err.contains("limite"));
        });
    }
}
