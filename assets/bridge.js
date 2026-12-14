const desktop = (() => {
  const isTauri = !!window.__TAURI__?.core;
  if (!isTauri) {
    async function webSnapshot() {
      const response = await fetch('/api/snapshot', {
        cache: 'no-store',
        credentials: 'same-origin',
        redirect: 'manual',
        headers: {Accept: 'application/json'}
      });
      if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
        throw Object.assign(new Error('Sessão de acesso expirada.'), {status: 401, authExpired: true});
      }
      if (response.status === 401 || response.status === 403) {
        throw Object.assign(new Error('Sessão de acesso expirada.'), {status: response.status, authExpired: true});
      }
      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        throw Object.assign(new Error('Autenticação necessária no navegador.'), {status: 401, authExpired: true});
      }
      if (!response.ok) {
        throw Object.assign(new Error('Falha ao consultar o painel web (HTTP ' + response.status + ').'), {status: response.status});
      }
      return response.json();
    }
    return {
      mode: 'web',
      invoke: async () => {
        throw Object.assign(new Error('Operação indisponível no modo web somente leitura.'), {status: 403});
      },
      webSnapshot,
      reset: () => {}
    };
  }

  const commands = {
    session: 'has_session',
    login: 'open_onvio_login',
    logout: 'sign_out',
    read: 'messenger_read',
    publish: 'publish_web_snapshot'
  };
  async function invoke(action, path) {
    try {
      return await window.__TAURI__.core.invoke(commands[action], path ? {path} : {});
    } catch (failure) {
      throw Object.assign(new Error(failure?.message || 'O aplicativo não concluiu a operação.'), {status: failure?.status});
    }
  }
  let reader;
  async function snapshot(progress, onList) {
    if (!reader) reader = (await import('./messenger.mjs')).createReader();
    return reader(path => invoke('read', path), Date.now(), progress, onList);
  }
  function publish(payload) {
    if (!payload) return Promise.resolve();
    return window.__TAURI__.core.invoke(commands.publish, {snapshot: payload}).catch(() => {});
  }
  return {mode: 'desktop', invoke, snapshot, publish, reset: () => { reader = null; }};
})();
