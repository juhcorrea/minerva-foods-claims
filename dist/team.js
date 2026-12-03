(function (global) {
  'use strict';

  const displayName = identity => String(identity?.name || identity?.label || identity?.email || 'Pessoa autorizada');
  const accessStatus = identity => identity?.status || (identity?.approved === true ? 'approved' : 'pending');
  const isApprovedSession = identity => Boolean(identity?.authenticated && identity?.approved === true && ['admin','editor','reviewer','viewer'].includes(identity?.role) && !['pending','revoked','rejected','denied'].includes(identity?.status));
  const roleLabel = role => ({admin:'Admin',editor:'Atualizar bases',reviewer:'Conferente',viewer:'Consulta'})[role] || 'Consulta';
  const publicProfile = identity => isApprovedSession(identity) ? {name:displayName(identity), email:String(identity.email || ''), role:identity.role} : null;
  const logoutDestination = result => result?.logoutUrl === '/cdn-cgi/access/logout' ? '/cdn-cgi/access/logout' : '/';
  const escapeHTML = value => String(value == null ? '' : value).replace(/[&<>"']/g, char => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[char]));
  function reportQuery(options) {
    const params = new URLSearchParams();
    const opts = options || {};
    if (opts.allYears !== true && Array.isArray(opts.years) && opts.years.length) params.set('years', [...new Set(opts.years.map(Number).filter(Number.isInteger))].sort((a,b)=>a-b).join(','));
    if (opts.allYears === true) params.set('allYears', '1');
    const months = Array.isArray(opts.months) ? [...new Set(opts.months.map(Number).filter(month => Number.isInteger(month) && month >= 1 && month <= 12))].sort((a,b)=>a-b) : [];
    if (months.length && months.length < 12) params.set('months', months.join(','));
    if (opts.asOf) params.set('asOf', String(opts.asOf));
    for(const [key,plural] of [['supplier','suppliers'],['operation','operations'],['controlOperation','controlOperations'],['claimStatus','claimStatuses']]){
      const value=opts[plural]??opts[key],values=Array.isArray(value)?value:value?[value]:[];
      for(const selected of [...new Set(values.filter(Boolean).map(String))].sort())params.append(key,selected);
    }
    params.set('correctionScenario', String(opts.correctionScenario ?? 'corrected'));
    if (opts.reportView === 'suppliers') params.set('view', 'suppliers');
    return params.toString();
  }
  // Session-memory only. Revalidate access and both data revisions before reuse;
  // never persist published financial models in browser storage.
  function createReportCache(limit = 2) {
    const entries = new Map();
    return {
      get(key) { return entries.get(key); },
      delete(key) { entries.delete(key); },
      valid(payload, meta) {
        return Boolean(payload?.revision && payload.revision === meta?.reportMeta?.revision &&
          (payload.projectionVersion ?? null) === (meta?.reportMeta?.projectionVersion ?? null) &&
          payload.model?.meta?.correctionProgressRevision === meta?.correctionProgressRevision &&
          typeof meta?.correctionProgressRevision === 'string' &&
          (payload.model?.meta?.agingDate ?? payload.model?.procurementReport?.meta?.agingDate) === meta?.agingDate && typeof meta?.agingDate === 'string');
      },
      put(key, payload) {
        if (!payload?.model || !payload.revision) return;
        for (const [id, value] of entries) if (value.revision !== payload.revision || (value.projectionVersion ?? null) !== (payload.projectionVersion ?? null)) entries.delete(id);
        entries.delete(key); entries.set(key, payload);
        while (entries.size > limit) entries.delete(entries.keys().next().value);
      },
      clear() { entries.clear(); }
    };
  }
  // Pure helpers are available to local Node checks; hosted behavior never starts there.
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {displayName, accessStatus, isApprovedSession, publicProfile, roleLabel, logoutDestination, escapeHTML, reportQuery, createReportCache};
    return;
  }
  if (global.MINERVA_HOSTED !== true) return;

  const app = global.MinervaApp;
  const $ = id => document.getElementById(id);
  let session = null;
  let sessionVersion = 0;
  let publishing = false;
  let loadingReport = false;
  let reportController = null;
  let loadVersion = 0;
  let publishedMeta = null;
  const reportCache = createReportCache();
  let sessionWatchTimer = null;
  let sessionCheckInFlight = false;
  let lastSessionCheckAt = 0;
  let organizationView=null,organizationScope='',memberProfileView=null;
  const body = document.body;
  body.classList.add('team-hosted', 'team-session-pending');

  function updateProfile() {
    const profile = publicProfile(session);
    const scope=profile?session.userId+':'+session.role:'';if(scope!==organizationScope){organizationScope=scope;organizationView?.reset();memberProfileView?.reset();}
    if ($('teamEmail')) $('teamEmail').textContent = profile ? profile.name : '';
    if ($('teamRole')) $('teamRole').textContent = profile ? roleLabel(profile.role) + ' · ' + ({admin:'bases, correções e acessos',editor:'publica bases e marca correções',reviewer:'marca e desmarca correções',viewer:'relatório compartilhado'})[profile.role] : '';
    document.dispatchEvent(new CustomEvent('minerva:session-updated', {detail:profile}));
  }
  function timestamp(value) {
    if (!value) return '';
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '';
    return new Intl.DateTimeFormat('pt-BR', {dateStyle:'short', timeStyle:'short', timeZone:'America/Sao_Paulo'}).format(date);
  }
  function setMessage(message, error) {
    const el = $('teamMessage');
    if (!el) return;
    el.textContent = message || '';
    el.classList.toggle('is-error', Boolean(error));
  }
  function reportLoadStatus(status, message='', progress=null) {
    app.state.publishedLoadStatus=status;
    const loading=status==='loading',failed=status==='error',panel=$('publishedLoadStatus');
    body.classList.toggle('report-first-load',(loading||failed)&&!app.state.model);
    if (!panel) return;
    panel.hidden=!loading&&!failed;
    panel.classList.toggle('is-error',failed);
    $('publishedLoadTitle').textContent=failed?'Não Foi Possível Atualizar':app.state.model?'Atualizando A Base Publicada':'Buscando A Base Publicada';
    const previousDate=app.state.publishedMeta?.updatedAt;
    $('publishedLoadMessage').textContent=message+(app.state.model&&(loading||failed)?' Os dados da última leitura permanecem na tela'+(previousDate?' · publicação de '+timestamp(previousDate):'')+'.':'');
    const meter=$('publishedLoadProgress');meter.hidden=!loading;
    if(progress&&Number.isInteger(progress.total)&&progress.total>0&&Number.isInteger(progress.loaded)&&progress.loaded>=0&&progress.loaded<=progress.total){meter.max=progress.total;meter.value=progress.loaded;meter.setAttribute('aria-valuetext',progress.loaded+' de '+progress.total+' partes conferidas');}
    else{meter.removeAttribute('value');meter.removeAttribute('aria-valuetext');}
    $('publishedLoadRetry').hidden=!failed;
    panel.setAttribute('aria-busy',String(loading));
  }
  function memberMessage(message, error) {
    const el = $('teamMemberMessage');
    if (!el) return;
    el.textContent = message || '';
    el.classList.toggle('is-error', Boolean(error));
  }
  function createUI() {
    const shell = document.querySelector('.app-shell') || body;
    const gate = document.createElement('section');
    gate.id = 'teamGate';
    gate.className = 'team-gate';
    gate.setAttribute('aria-live', 'polite');
    gate.innerHTML = '<span class="section-kicker">MINERVA FOODS · CLAIMS</span><h1 id="teamGateTitle">Confirmando seu acesso…</h1><p id="teamGateText">Aguarde enquanto verificamos seu acesso.</p><div class="team-gate-actions"><a id="teamLoginLink" class="button button-primary" href="/" hidden>Voltar à entrada</a><button id="teamChangeAccount" class="button button-outline" type="button" hidden>Sair deste acesso</button><button id="teamRetrySession" class="button button-outline" type="button" hidden>Tentar novamente</button></div>';
    shell.insertBefore(gate, shell.querySelector('main'));
    $('teamRetrySession').addEventListener('click', boot);
    $('teamChangeAccount').addEventListener('click', logout);
    $('publishedLoadRetry')?.addEventListener('click',()=>loadReport(app.getOptions()));

    const toolbar = document.createElement('section');
    toolbar.id = 'teamToolbar';
    toolbar.className = 'team-toolbar';
    toolbar.setAttribute('aria-label', 'Relatório compartilhado');
    toolbar.innerHTML = '<div class="team-account"><span class="team-account-dot" aria-hidden="true"></span><div><strong id="teamEmail"></strong><span id="teamRole"></span></div><button id="teamSignout" class="team-signout" type="button">Sair</button></div><div class="team-actions"><button id="teamRefresh" class="button button-outline" type="button">Atualizar visão</button><button id="teamCopyLink" class="button button-outline" type="button">Copiar link</button><button id="teamManage" class="button button-outline" type="button" hidden>Usuários E Solicitações</button><button id="teamPublish" class="button button-primary" type="button" hidden disabled>Publicar Atualização</button></div><div id="teamPublication" class="team-publication"></div><p id="teamMessage" class="team-message" role="status" aria-live="polite"></p><div id="teamCopyFallback" class="team-copy-fallback" hidden><label for="teamLinkInput">Copie este link e compartilhe com as pessoas autorizadas</label><input id="teamLinkInput" type="text" readonly><button id="teamCloseCopy" class="button button-text" type="button">Fechar</button></div>';
    const main = document.querySelector('main');
    const filters = document.querySelector('.filters-panel');
    if (main) {
      // Filters may be nested inside the collapsible block; insertBefore needs a direct child.
      let anchor = filters;
      while (anchor && anchor.parentElement !== main) anchor = anchor.parentElement;
      main.insertBefore(toolbar, anchor || main.firstChild);
    }
    else shell.append(toolbar);

    const members = document.createElement('dialog');
    members.id = 'teamMembersDialog';
    members.className = 'team-members-dialog';
    members.setAttribute('aria-labelledby', 'teamMembersTitle');
    members.innerHTML = '<div class="dialog-heading"><div><span class="section-kicker">COMPARTILHAMENTO DO RELATÓRIO</span><h2 id="teamMembersTitle">Usuários E Solicitações</h2></div><button id="teamCloseMembers" class="icon-button" type="button" aria-label="Fechar usuários e solicitações">×</button></div><p class="team-member-intro">Compartilhe o link normal do relatório. Cada pessoa informa o nome e solicita acesso; confira o nome e o código do pedido antes de aprovar. A aprovação libera Consulta. Depois, escolha o perfil e clique em Aplicar.</p><div id="teamAdminsList" class="team-admins-list"></div><div class="team-requests-tip"><span>Backup privado para migração: código, bases publicadas, correções e perfis. Sem credenciais ou sessões antigas.</span><button id="teamDownloadMigration" class="button button-outline" type="button" hidden>Baixar backup privado</button></div><div class="team-requests-tip"><span>Admin gerencia bases, correções e acessos. Atualizar bases importa, publica e marca correções. Conferente somente marca e desmarca Já ajustei. Consulta visualiza o relatório.</span><button id="teamRefreshMembers" class="button button-outline" type="button">Atualizar pedidos</button></div><p id="teamMemberMessage" class="team-message" role="status" aria-live="polite"></p><div id="teamMembersList" class="team-members-list"></div>';
    body.append(members);
    const accessPanel=document.createElement('section');accessPanel.id='teamAccessPanel';accessPanel.setAttribute('role','tabpanel');accessPanel.setAttribute('aria-labelledby','teamAccessTab');for(const child of Array.from(members.children).slice(1))accessPanel.append(child);
    const tabs=document.createElement('div');tabs.className='team-admin-tabs';tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','Administração');tabs.innerHTML='<button id="teamAccessTab" type="button" role="tab" aria-selected="true" aria-controls="teamAccessPanel">Usuários E Solicitações</button><button id="teamOrganizationTab" type="button" role="tab" aria-selected="false" aria-controls="teamOrganizationPanel" tabindex="-1">Organograma</button>';
    const orgPanel=document.createElement('section');orgPanel.id='teamOrganizationPanel';orgPanel.hidden=true;orgPanel.setAttribute('role','tabpanel');orgPanel.setAttribute('aria-labelledby','teamOrganizationTab');members.append(tabs,accessPanel,orgPanel);
    organizationView=global.MinervaOrganization?.mount(orgPanel,getOrganization);
    memberProfileView=global.MinervaMemberProfile?.mount({getProfile:getMemberProfile,saveProfile:saveMemberProfile,getManagers:getProfileManagers,onSaved:result=>{global.MinervaProfile?.applyExternalUpdate?.(result);organizationView?.reset();memberMessage('Perfil atualizado. O organograma já considera o gestor informado.');}});
    $('teamAccessTab').addEventListener('click',()=>selectAdminTab(false));$('teamOrganizationTab').addEventListener('click',()=>selectAdminTab(true));
    tabs.addEventListener('keydown',event=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(event.key)){event.preventDefault();const org=event.key==='End'||event.key!=='Home'&&document.activeElement===$('teamAccessTab');selectAdminTab(org);$(org?'teamOrganizationTab':'teamAccessTab').focus();}});
    members.addEventListener('close',()=>{organizationView?.reset();memberProfileView?.reset();selectAdminTab(false);});
    $('teamCloseMembers').addEventListener('click', () => members.close());
    $('teamMembersList').addEventListener('click', changeMemberAccess);
    members.addEventListener('click',event=>{const button=event.target.closest('[data-edit-member-profile]');if(!button||!isApprovedSession(session)||session.role!=='admin')return;void memberProfileView?.open({id:button.dataset.editMemberProfile,name:button.dataset.memberName});});
    $('teamRefreshMembers').addEventListener('click', refreshMemberList);
    $('teamDownloadMigration').addEventListener('click', downloadMigration);
    $('teamSignout').addEventListener('click', logout);
    $('teamManage').addEventListener('click', openMembers);
    $('teamPublish').addEventListener('click', publishReport);
    $('teamCopyLink').addEventListener('click', copyLink);
    $('teamCloseCopy').addEventListener('click', () => { $('teamCopyFallback').hidden = true; });
    $('teamRefresh').addEventListener('click', () => {
      if (hasDraft()) { setMessage('Publique a análise local ou limpe a seleção dos arquivos antes de recarregar a versão compartilhada.'); return; }
      reportCache.clear(); loadReport(app.getOptions());
    });
    document.addEventListener('minerva:model-updated', refreshControls);
    global.addEventListener('focus', checkSessionAccess);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') stopSessionWatch();
      else if (session?.approved) { startSessionWatch(); checkSessionAccess(); }
    });
    // The clear-selection event is also observed for compatibility with the standalone app.
    $('clearFiles')?.addEventListener('click', () => setTimeout(refreshControls, 0));
  }

  function lockGate(title, message, options) {
    const opts = options || {};
    stopSessionWatch();
    session = null;
    sessionVersion++;
    reportCache.clear();
    sessionCheckInFlight = false;
    global.MinervaClientAnalysis?.clear();
    global.MinervaClientBackup?.clear();
    updateProfile();
    publishedMeta = null;
    if ($('sidebarUpdatedAt')) { $('sidebarUpdatedAt').textContent = 'Acesso encerrado'; $('sidebarUpdatedAt').removeAttribute('datetime'); }
    if ($('sidebarUpdatedBy')) $('sidebarUpdatedBy').textContent = '';
    if (reportController) reportController.abort();
    ++loadVersion; reportController = null; loadingReport = false;
    reportLoadStatus('idle');
    body.classList.remove('team-session-pending', 'team-authenticated', 'team-admin', 'team-editor', 'team-reviewer', 'team-viewer');
    body.classList.add('team-denied');
    $('teamGate').hidden = false;
    $('teamGateTitle').textContent = title;
    $('teamGateText').textContent = message;
    $('teamLoginLink').hidden = !opts.login;
    $('teamChangeAccount').hidden = !opts.changeAccount;
    $('teamRetrySession').hidden = !opts.retry;
    if ($('teamMembersDialog')?.open) $('teamMembersDialog').close();
    $('teamMembersList')?.replaceChildren();
    $('teamAdminsList')?.replaceChildren();
    if ($('importDialog')?.open) $('importDialog').close();
    if ($('detailDialog')?.open) $('detailDialog').close();
    if (app) {
      app.state.bd = app.state.control = app.state.model = null;
      app.state.demo = false;
      app.state.supplierOptions = [];
      app.state.publishedMeta = null;
    }
  }

  function stopSessionWatch() {
    if (sessionWatchTimer !== null) global.clearInterval(sessionWatchTimer);
    sessionWatchTimer = null;
  }
  function startSessionWatch() {
    stopSessionWatch();
    if (session?.approved && document.visibilityState !== 'hidden') {
      sessionWatchTimer = global.setInterval(checkSessionAccess, 60000);
    }
  }
  async function checkSessionAccess() {
    if (!session?.approved || sessionCheckInFlight || document.visibilityState === 'hidden') return;
    // Focus and visibility events often arrive together; perform one check.
    if (Date.now() - lastSessionCheckAt < 2000) return;
    sessionCheckInFlight = true;
    lastSessionCheckAt = Date.now();
    const currentUser = session.userId;
    const currentRole = session.role;
    const version = sessionVersion;
    try {
      const result = await api('/api/session');
      if (version !== sessionVersion || !session?.approved) return;
      if (!isApprovedSession(result)) {
        const pending = accessStatus(result) === 'pending';
        lockGate(pending ? 'Seu pedido está aguardando aprovação.' : 'Seu acesso foi encerrado.', pending ? 'A administração precisa aprovar sua solicitação para continuar.' : 'O acesso expirou ou foi revogado. Volte à entrada para consultar sua situação.', {login:true, changeAccount:Boolean(result.authenticated), retry:pending});
      } else if (result.userId !== currentUser || result.role !== currentRole) {
        lockGate('O acesso deste navegador mudou.', 'Volte à entrada para abrir o painel com o acesso atual.', {login:true, changeAccount:true});
      } else {session = result;updateProfile();}
    } catch (error) {
      if (version !== sessionVersion) return;
      if (error.status === 401 || error.status === 403) {
        lockGate('Seu acesso foi encerrado.', error.message, {login:true, changeAccount:true});
      }
      // A temporary network failure does not trigger a retry loop or reload data.
    } finally { if (version === sessionVersion) sessionCheckInFlight = false; }
  }

  async function api(path, options) {
    const opts = options || {};
    const requestSessionVersion = sessionVersion;
    const diagnose = global.location?.search && new URLSearchParams(global.location.search).get('diagnostico') === '1';
    const started = diagnose ? global.performance.now() : 0;
    const headers = Object.assign({'Accept':'application/json'}, opts.headers || {});
    if (opts.method && opts.method !== 'GET') {
      headers['Content-Type'] = 'application/json';
      headers['X-Minerva-Request'] = '1';
    }
    let response;
    try { response = await fetch(path, Object.assign({credentials:'same-origin', cache:'no-store'}, opts, {headers})); }
    catch (error) {
      if (error.name === 'AbortError') throw error;
      const problem = new Error('Não foi possível conectar ao relatório. Confira sua conexão e tente novamente.');
      problem.network = true;
      throw problem;
    }
    const received = diagnose ? global.performance.now() : 0;
    let payload;
    try { payload = await response.json(); }
    catch { payload = null; }
    if (diagnose && path.startsWith('/api/report')) global.console.info('MINERVA_PERF '+JSON.stringify({phase:'request',route:path.split('?')[0],headersMs:Math.round(received-started),bodyMs:Math.round(global.performance.now()-received)}));
    if (!response.ok) {
      const error = new Error(payload?.error || (response.status === 401 ? 'Seu acesso expirou. Volte à entrada para continuar.' : response.status === 403 ? 'Seu acesso não está liberado para este relatório.' : 'Não foi possível concluir a solicitação. Tente novamente.'));
      error.status = response.status;
      error.code = payload?.code;
      error.payload = payload;
      if (requestSessionVersion === sessionVersion && path !== '/api/session' && (response.status === 401 || response.status === 403)) {
        lockGate(response.status === 401 ? 'Entre para continuar.' : 'Acesso não liberado.', error.message, {login:true, changeAccount:true, retry:response.status === 403});
      }
      throw error;
    }
    if (response.status === 204) return {};
    if (!payload || typeof payload !== 'object') throw new Error('O relatório retornou uma resposta incompleta. Tente novamente.');
    return payload;
  }

  function hasDraft() { return Boolean(app?.state.bd || app?.state.control); }
  function canUpdateBases() { return ['admin','editor'].includes(session?.role); }
  function canMarkProgress() { return Boolean(session?.approved && ['admin','editor','reviewer'].includes(session.role)); }
  function startClientMaintenance() {
    if (session?.analysisMode !== 'browser' || !canUpdateBases()) return;
    void global.MinervaClientAnalysis?.maintain?.({api, allowed:() => Boolean(session?.approved && session.analysisMode === 'browser' && canUpdateBases())});
  }
  function publishable() { return Boolean(canUpdateBases() && app?.state.bd && app?.state.control && app?.state.model && !app.state.demo); }
  function refreshControls() {
    if (!session || !app) return;
    const draft = hasDraft();
    const admin = session.role === 'admin';
    $('teamPublish').hidden = !canUpdateBases();
    $('teamManage').hidden = !admin;
    $('teamDownloadMigration').hidden = !admin;
    $('teamPublish').disabled = !publishable() || publishing || loadingReport;
    $('teamPublish').textContent = publishing ? 'Publicando…' : 'Publicar Atualização';
    $('teamRefresh').disabled = publishing || loadingReport || draft;
    $('teamRefresh').textContent = loadingReport ? 'Atualizando…' : 'Atualizar visão';
    const publication = $('teamPublication');
    for (const id of ['sidebarUpdatedAt','sidebarControlUpdatedAt']) {
      const el=$(id);if(!el)continue;
      el.textContent=publishedMeta?.updatedAt?timestamp(publishedMeta.updatedAt):'—';
      if(publishedMeta?.updatedAt)el.setAttribute('datetime',publishedMeta.updatedAt);else el.removeAttribute('datetime');
    }
    if($('sidebarRefresh'))$('sidebarRefresh').disabled=publishing||loadingReport||draft;
    if($('sidebarLoadLabel'))$('sidebarLoadLabel').textContent=publishing?'Publicando…':loadingReport?'Atualizando…':draft?'Prévia não publicada':publishedMeta?.updatedAt?'Bases publicadas':'Aguardando bases';
    if($('sidebarLoadDot'))$('sidebarLoadDot').classList.toggle('is-published',Boolean(publishedMeta?.updatedAt&&!draft&&!publishing&&!loadingReport));
    if($('sidebarUpdatedBy'))$('sidebarUpdatedBy').textContent='Horário de Brasília';
    publication.replaceChildren();
    const text = document.createElement('span');
    if (publishedMeta?.updatedAt) text.textContent = 'Responsável: Administração · Publicado por ' + (publishedMeta.updatedBy || 'administração') + ' em ' + timestamp(publishedMeta.updatedAt) + ' · horário de Brasília.';
    else text.textContent = 'Responsável: Administração · Nenhum relatório publicado para a equipe.';
    publication.append(text);
    if (canUpdateBases() && draft) {
      const tag = document.createElement('strong');
      tag.className = 'team-draft-label';
      tag.textContent = app.state.model ? 'Prévia local: a equipe só verá esta atualização depois de publicar.' : 'Arquivos em preparação: analise as duas planilhas antes de publicar.';
      publication.append(tag);
    }
  }

  function showEmptyReport() {
    app.state.model = null;
    if ($('loadedContent')) $('loadedContent').hidden = true;
    if ($('emptyState')) $('emptyState').hidden = false;
    if ($('exportReport')) $('exportReport').disabled = true;
    if ($('exportCorrections')) $('exportCorrections').disabled = true;
    if (!canUpdateBases()) {
      $('emptyState').innerHTML = '<div class="team-awaiting"><span class="section-kicker">RELATÓRIO COMPARTILHADO</span><h2>Nenhum relatório publicado.</h2><p>Aguarde a publicação das planilhas pela administração. A última versão ficará disponível aqui para toda a equipe autorizada.</p><button id="teamEmptyRefresh" class="button button-outline" type="button">Verificar atualização</button></div>';
      $('teamEmptyRefresh').addEventListener('click', () => loadReport(app.getOptions()));
    }
    app.view('overview');
  }

  async function loadReport(options) {
    if (!session?.approved) return false;
    const diagnose = global.location?.search && new URLSearchParams(global.location.search).get('diagnostico') === '1';
    const started = diagnose ? global.performance.now() : 0;
    const opts = options || app.getOptions();
    if (Array.isArray(opts.years) && !opts.years.length) { setMessage('Selecione pelo menos um ano para a análise.', true); return false; }
    if (!opts.asOf) { setMessage('Informe a data da análise.', true); return false; }
    if (reportController) reportController.abort();
    const controller = new AbortController();
    reportController = controller;
    const requestVersion = ++loadVersion;
    const browserAnalysis = session.analysisMode === 'browser';
    let timedOut = false, phase = browserAnalysis ? 'download' : 'server', timeout;
    const deadline = milliseconds => {
      global.clearTimeout(timeout);
      timeout = global.setTimeout(() => { timedOut = true; controller.abort(); }, milliseconds);
    };
    deadline(browserAnalysis ? 180000 : 30000);
    const onProgress = progress => {
      if (requestVersion !== loadVersion || controller.signal.aborted || !session?.approved) return;
      const visibleStatus = global.document?.getElementById('sidebarLoadLabel');
      if (progress.phase === 'projection') {
        if (phase !== 'projection') { phase = 'projection'; deadline(600000); }
        const parts = progress.total > 0 ? ' '+progress.loaded+'/'+progress.total : '';
        if (visibleStatus) visibleStatus.textContent = 'Preparando leitura'+parts+'…';
        setMessage('Preparando a leitura das bases já armazenadas'+parts+'. Nenhuma importação ou nova publicação será feita.');
      } else if (progress.phase === 'analysis') {
        if (phase !== 'analysis') { phase = 'analysis'; deadline(60000); }
        if (visibleStatus) visibleStatus.textContent = 'Calculando relatório…';
        setMessage('Bases conferidas. Calculando o relatório no navegador…');
      } else if (progress.phase === 'download' && phase === 'download') {
        if (visibleStatus) visibleStatus.textContent = 'Carregando '+progress.loaded+'/'+progress.total+' partes';
        setMessage('Carregando a publicação: '+progress.loaded+' de '+progress.total+' partes conferidas…');
      } else if (progress.phase === 'manifest') {
        if (phase === 'projection') { phase = 'download'; deadline(180000); }
        if (visibleStatus) visibleStatus.textContent = 'Conferindo publicação…';
        setMessage('Conferindo a versão publicada…');
      }
      reportLoadStatus('loading',$('teamMessage')?.textContent||'Buscando a base publicada…',progress.phase==='download'||progress.phase==='projection'?progress:null);
    };
    loadingReport = true;
    reportLoadStatus('loading','Conferindo a última versão publicada…');
    refreshControls();
    try {
      const key = reportQuery(opts);
      const fullKey = reportQuery({...opts, reportView:'full'});
      const supplierKey = reportQuery({...opts, reportView:'suppliers'});
      // A complete model can serve the comparison, but a comparison cannot serve other tabs.
      let payload = reportCache.get(fullKey) || (opts.reportView === 'suppliers' ? reportCache.get(key) : null);
      if (payload) {
        let metadata;
        try { metadata = await api('/api/report/meta', {signal:controller.signal}); }
        catch(error) {
          if (!browserAnalysis || error.status !== 409 || error.code !== 'REPORT_PROJECTION_OUTDATED') throw error;
          reportCache.clear(); payload = null;
        }
        if (requestVersion !== loadVersion || controller.signal.aborted || !session?.approved) return false;
        if (!reportCache.valid(payload, metadata)) { reportCache.clear(); payload = null; }
      }
      const reused = Boolean(payload);
      if (!payload) {
        if (session.analysisMode === 'browser') {
          if (!global.MinervaClientAnalysis) throw new Error('Atualize a página para carregar o cálculo no navegador.');
          payload = await global.MinervaClientAnalysis.load(opts, {api, signal:controller.signal, onProgress, canUpgrade:() => Boolean(session?.approved && session.role === 'admin')});
        } else payload = await api('/api/report?' + key, {signal:controller.signal});
      }
      if (requestVersion !== loadVersion || controller.signal.aborted || !session?.approved) return false;
      const lightweight = payload.model?.meta?.reportView === 'suppliers';
      if (!lightweight) reportCache.delete(supplierKey);
      reportCache.put(lightweight ? supplierKey : fullKey, payload);
      publishedMeta = payload.revision ? payload : null;
      if (!payload.model) {
        showEmptyReport();
        reportLoadStatus('empty');
        setMessage(canUpdateBases() ? 'Carregue e analise as duas planilhas. Depois clique em Publicar atualização para disponibilizar o relatório.' : 'Nenhum relatório publicado. Aguarde a administração.');
        return true;
      }
      const rendering = diagnose ? global.performance.now() : 0;
      if(app.setPublishedReport(payload)===false)return false;
      if (diagnose) {
        const renderMs = Math.round(global.performance.now()-rendering), view = app.state.view;
        global.requestAnimationFrame(()=>global.requestAnimationFrame(()=>{
          if(requestVersion===loadVersion && session?.approved)global.console.info('MINERVA_PERF '+JSON.stringify({phase:'visible',view,reused,requestMs:Math.round(rendering-started),renderMs,totalMs:Math.round(global.performance.now()-started)}));
        }));
      }
      setMessage('Você está consultando a última versão publicada do relatório.');
      reportLoadStatus('ready');
      return true;
    } catch (error) {
      if (requestVersion !== loadVersion) return false;
      if (error.name === 'AbortError') {
        if (timedOut) setMessage(phase === 'projection' ? 'A preparação da leitura ultrapassou 10 minutos. As bases foram preservadas; use Atualizar visão para retomar de onde parou.' : phase === 'download' ? 'O carregamento das bases ultrapassou 3 minutos. A publicação foi preservada; tente novamente em Atualizar visão.' : phase === 'analysis' ? 'O cálculo no navegador ultrapassou 1 minuto. Tente novamente em Atualizar visão.' : 'A atualização demorou mais de 30 segundos. Tente novamente em Atualizar visão.', true);
        if(timedOut)reportLoadStatus('error',$('teamMessage')?.textContent||'O carregamento demorou mais que o esperado. Tente novamente.');
        return false;
      }
      if (error.status === 401 || error.status === 403) {
        lockGate('Seu acesso foi encerrado.', error.message, {login:true, changeAccount:true});
        return false;
      }
      if (error.status === 404) {
        publishedMeta = null;
        showEmptyReport();
        reportLoadStatus('empty');
        setMessage('Nenhum relatório publicado. Aguarde a administração.');
        return true;
      }
      setMessage(error.message, true);
      reportLoadStatus('error',error.message||'Verifique a conexão e tente novamente.');
      return false;
    } finally {
      global.clearTimeout(timeout);
      if (requestVersion === loadVersion) { loadingReport = false; reportController = null; refreshControls(); }
    }
  }

  async function publishReport() {
    if (!publishable() || publishing) return;
    const opts = app.getOptions(),version=sessionVersion;
    if (!opts.asOf) { setMessage('Informe a data da análise antes de publicar.', true); return; }
    const payload = {
      bd:app.state.bd, control:app.state.control,
      files:{bd:app.state.bdName || 'BD.xlsx', control:app.state.controlName || 'Controle de Recebimento.xlsx'},
      asOf:opts.asOf, demo:false
    };
    publishing = true;
    refreshControls();
    setMessage('Publicando a análise para a equipe…');
    try {
      const expectedRevision = publishedMeta?.revision || session.reportMeta?.revision || 'none';
      let saved;
      if (session.analysisMode === 'browser') {
        if (!global.MinervaClientAnalysis) throw new Error('Atualize a página antes de publicar as bases.');
        saved = await global.MinervaClientAnalysis.publish(payload, {api, expectedRevision, onProgress:({sent,total})=>setMessage('Publicando as bases: '+sent+' de '+total+' partes…')});
      } else saved = await api('/api/report', {method:'POST', headers:{'If-Match':'"' + expectedRevision + '"'}, body:JSON.stringify(payload)});
      if(version!==sessionVersion||!session?.approved||!canUpdateBases())return;
      reportCache.clear();
      publishedMeta = saved;
      session.reportMeta = saved;
      app.state.bd = app.state.control = null;
      app.state.demo = false;
      ['bdFile','controlFile'].forEach(id => { if ($(id)) $(id).value = ''; });
      if ($('bdFileInfo')) $('bdFileInfo').textContent = 'Nenhum arquivo selecionado';
      if ($('controlFileInfo')) $('controlFileInfo').textContent = 'Nenhum arquivo selecionado';
      if ($('runAnalysis')) $('runAnalysis').disabled = true;
      const loaded = await loadReport(opts);
      if(version!==sessionVersion||!session?.approved||!canUpdateBases())return;
      startClientMaintenance();
      setMessage(loaded ? 'Atualização publicada. Toda a equipe autorizada já pode consultar esta versão.' : 'A atualização foi publicada, mas não foi possível recarregar a visão. Clique em Atualizar visão para tentar novamente.', !loaded);
    } catch (error) { if(version===sessionVersion&&session?.approved)setMessage(error.message, true); }
    finally { publishing = false; refreshControls(); }
  }

  function memberRow(member, status) {
    const id = String(member.id || member.memberId || member.requestId || '');
    const name = displayName(member);
    const code = member.requestCode || member.code || '';
    const detail = [];
    if (code) detail.push('Pedido ' + code);
    if (member.email) detail.push(String(member.email));
    const when = status === 'pending' ? member.requestedAt || member.createdAt : status === 'approved' ? member.approvedAt || member.grantedAt : member.revokedAt || member.rejectedAt || member.updatedAt;
    if (when) detail.push(timestamp(when));
    if (status === 'approved') detail.push(roleLabel(member.role));
    const attrs = ' data-member-id="' + escapeHTML(id) + '" data-member-name="' + escapeHTML(name) + '"';
    let actions = '';
    if (id && status === 'pending') {
      actions = '<button class="button button-primary team-approve" type="button" data-member-action="approve"' + attrs + ' aria-label="Aprovar acesso de ' + escapeHTML(name) + '">Aprovar</button><button class="button team-revoke" type="button" data-member-action="reject"' + attrs + ' aria-label="Rejeitar pedido de ' + escapeHTML(name) + '">Rejeitar</button>';
    } else if (id && status === 'approved') {
      actions = '<label class="team-member-role">Tipo de acesso<select data-member-role aria-label="Tipo de acesso de ' + escapeHTML(name) + '">' + ['viewer','reviewer','editor','admin'].map(role=>'<option value="'+role+'"'+(member.role===role?' selected':'')+'>'+roleLabel(role)+'</option>').join('') + '</select></label><button class="button button-outline" type="button" data-member-action="role"' + attrs + ' aria-label="Aplicar tipo de acesso de ' + escapeHTML(name) + '">Aplicar</button><button class="button team-revoke" type="button" data-member-action="revoke" ' + attrs + ' aria-label="Revogar acesso de ' + escapeHTML(name) + '">Revogar acesso</button>';
    } else if (id && ['revoked','rejected'].includes(status)) {
      actions = '<span class="badge neutral">' + escapeHTML(status === 'rejected' || !member.approvedAt ? 'Rejeitado' : 'Revogado') + '</span><button class="button button-outline team-approve" type="button" data-member-action="approve"' + attrs + ' aria-label="Liberar novamente o acesso de ' + escapeHTML(name) + '">Liberar novamente</button>';
    } else {
      actions = '<span class="badge neutral">' + escapeHTML(status === 'rejected' || !member.approvedAt ? 'Rejeitado' : 'Revogado') + '</span>';
    }
    if (id && ['pending','revoked','rejected'].includes(status)) {
      actions += '<button class="button team-delete-request" type="button" data-member-action="delete"' + attrs + ' aria-label="Excluir solicitação de ' + escapeHTML(name) + '">Excluir solicitação</button>';
    }
    if(id&&status==='approved')actions='<button class="button button-outline" type="button" data-edit-member-profile="'+escapeHTML(id)+'" data-member-name="'+escapeHTML(name)+'" aria-label="Editar Perfil De '+escapeHTML(name)+'">Editar Perfil</button>'+actions;
    return '<div class="team-member-row' + (['revoked','rejected'].includes(status) ? ' is-revoked' : '') + '"><div><strong>' + escapeHTML(name) + '</strong><span>' + escapeHTML(detail.join(' · ')) + '</span></div><div class="team-member-actions">' + actions + '</div></div>';
  }
  function renderMembers(payload) {
    const members = Array.isArray(payload.members) ? payload.members : [];
    const admins = Array.isArray(payload.admins) ? payload.admins : [];
    const historyOpen = $('teamMembersList').querySelector('.team-closed-accesses')?.open === true;
    $('teamAdminsList').innerHTML = admins.map(admin => '<div class="team-admin-fixed"><div><strong>' + escapeHTML(displayName(admin)) + '</strong><span>' + (admin.id === 'developer' ? 'Acesso administrativo · apoio técnico' : 'Administradora · responsável pelo setor') + '</span></div><div class="team-member-actions"><span class="badge">Administração</span><button class="button button-outline" type="button" data-edit-member-profile="'+escapeHTML(admin.id)+'" data-member-name="'+escapeHTML(displayName(admin))+'" aria-label="Editar Perfil De '+escapeHTML(displayName(admin))+'">Editar Perfil</button></div></div>').join('');
    const lists = {pending:[], approved:[], closed:[]};
    for (const member of members) {
      if (admins.some(admin=>String(admin.id)===String(member.id))) continue;
      const status = accessStatus(member);
      if (status === 'pending') lists.pending.push(member);
      else if (status === 'approved') lists.approved.push(member);
      else lists.closed.push(member);
    }
    const section = (title, rows, status, empty) => '<section class="team-member-section"><div class="team-list-heading"><strong>' + title + '</strong><span>' + rows.length + '</span></div>' + (rows.length ? rows.map(member => memberRow(member, status || accessStatus(member))).join('') : '<p class="team-list-empty">' + empty + '</p>') + '</section>';
    $('teamMembersList').innerHTML = section('Solicitações pendentes', lists.pending, 'pending', 'Nenhuma solicitação aguardando aprovação.') + section('Acessos liberados', lists.approved, 'approved', 'Ainda não há acessos liberados.') + (lists.closed.length ? '<details class="team-closed-accesses"' + (historyOpen ? ' open' : '') + '><summary>Pedidos rejeitados e acessos revogados (' + lists.closed.length + ')</summary>' + section('Histórico de acessos', lists.closed, null, '') + '</details>' : '');
  }
  async function loadMembers() {
    const version=sessionVersion;
    const payload = await api('/api/members');
    if(version===sessionVersion&&session?.role==='admin')renderMembers(payload);
    return payload;
  }
  async function refreshMemberList() {
    if (session?.role !== 'admin') return;
    const button = $('teamRefreshMembers');
    button.disabled = true;
    memberMessage('Carregando os pedidos de acesso…');
    try { await loadMembers(); memberMessage('Pedidos atualizados. Confira o nome e o código antes de aprovar.'); }
    catch (error) { memberMessage(error.message, true); }
    finally { button.disabled = false; }
  }
  async function downloadMigration() {
    if (session?.role !== 'admin') return;
    const version=sessionVersion,stillAdmin=()=>version===sessionVersion&&session?.approved&&session.role==='admin';
    const button = $('teamDownloadMigration');
    if (button.disabled) return;
    button.disabled = true;
    memberMessage('Preparando o ZIP com os dados publicados…');
    try {
      if (session.analysisMode === 'browser') {
        if (!global.MinervaClientBackup) throw new Error('Atualize a página para preparar o backup no navegador.');
        await global.MinervaClientBackup.download({onProgress:memberMessage});
        if(!stillAdmin())return;
        memberMessage('Download iniciado. Guarde o ZIP em local privado: ele contém os dados reais e as instruções de restauração.');
        return;
      }
      const result = await fetch('/api/migration/export', {credentials:'same-origin', cache:'no-store', headers:{Accept:'application/zip'}});
      if(!stillAdmin())return;
      if (!result.ok) {
        const payload = await result.json().catch(() => null);
        throw new Error(payload?.error || 'Não foi possível preparar o backup privado. Confira seu acesso administrativo e tente novamente.');
      }
      if (!/^application\/zip(?:;|$)/i.test(result.headers.get('content-type') || '')) throw new Error('O download não retornou um ZIP válido. Atualize a página e tente novamente.');
      const blob = await result.blob();
      if(!stillAdmin())return;
      if (!blob.size) throw new Error('O backup retornou vazio. Tente novamente.');
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'Minerva-Claims-Migracao-Privada.zip';
      link.hidden = true;
      document.body.append(link);
      link.click();
      link.remove();
      global.setTimeout(() => URL.revokeObjectURL(url), 60000);
      memberMessage('Download iniciado. Guarde o ZIP em local privado: ele contém os dados reais e as instruções de restauração.');
    } catch (error) {
      if(stillAdmin())memberMessage(error.message || 'Não foi possível baixar o backup privado. Tente novamente.', true);
    } finally {
      button.disabled = false;
    }
  }
  async function openMembers() {
    if (session?.role !== 'admin') return;
    const dialog = $('teamMembersDialog');
    selectAdminTab(false);
    if (!dialog.open) dialog.showModal();
    await refreshMemberList();
  }
  function selectAdminTab(organization){
    const selected=organization&&isApprovedSession(session)&&session.role==='admin';
    for(const [id,on]of [['teamAccessTab',!selected],['teamOrganizationTab',selected]]){const tab=$(id);if(tab){tab.setAttribute('aria-selected',String(on));tab.setAttribute('tabindex',on?'0':'-1');}}
    if($('teamAccessPanel'))$('teamAccessPanel').hidden=selected;if($('teamOrganizationPanel'))$('teamOrganizationPanel').hidden=!selected;
    if(selected)void organizationView?.refresh();
  }
  async function changeMemberAccess(event) {
    const button = event.target.closest('[data-member-action]');
    if (!button || button.disabled || session?.role !== 'admin') return;
    const id = button.dataset.memberId;
    const name = button.dataset.memberName || 'esta pessoa';
    const action = button.dataset.memberAction;
    const version=sessionVersion;
    if (!id || !['approve','reject','revoke','role','delete'].includes(action)) return;
    if (action === 'delete' && !global.confirm('Excluir permanentemente a solicitação de ' + name + '?\n\nEla será removida da lista e do histórico de solicitações. A pessoa poderá enviar um novo pedido de acesso.')) return;
    const actions = button.closest('.team-member-actions');
    const selectedRole = actions?.querySelector('[data-member-role]')?.value;
    if (action === 'role' && !['admin','editor','reviewer','viewer'].includes(selectedRole)) return;
    const buttons = actions?.querySelectorAll('button,select') || [button];
    buttons.forEach(item => { item.disabled = true; });
    memberMessage(action === 'delete' ? 'Excluindo solicitação…' : action === 'role' ? 'Atualizando a permissão…' : action === 'approve' ? 'Liberando acesso…' : action === 'reject' ? 'Rejeitando solicitação…' : 'Revogando acesso…');
    let deleted = false;
    try {
      if (action === 'delete') { await api('/api/members/' + encodeURIComponent(id) + '/request', {method:'DELETE', body:'{}'}); deleted = true; }
      else if (action === 'role') await api('/api/members/' + encodeURIComponent(id) + '/role', {method:'POST', body:JSON.stringify({role:selectedRole})});
      else if (action === 'approve') await api('/api/members/' + encodeURIComponent(id) + '/approve', {method:'POST', body:'{}'});
      else await api('/api/members/' + encodeURIComponent(id), {method:'DELETE'});
      if(version!==sessionVersion||session?.role!=='admin')return;
      if(id===session.userId&&(action==='revoke'||action==='role'&&selectedRole!=='admin')){
        lockGate('Seu perfil de acesso mudou.', 'Entre novamente para usar o painel com a permissão atual.', {login:true,changeAccount:true});
        return;
      }
      await loadMembers();
      if(version!==sessionVersion||session?.role!=='admin')return;
      memberMessage(action === 'delete' ? 'Solicitação de ' + name + ' excluída.' : action === 'role' ? 'Permissão de ' + name + ' alterada para ' + roleLabel(selectedRole) + '.' : action === 'approve' ? 'Acesso liberado para ' + name + '.' : action === 'reject' ? 'Solicitação de ' + name + ' rejeitada.' : 'Acesso de ' + name + ' revogado.');
    } catch (error) {
      if(version!==sessionVersion||session?.role!=='admin')return;
      memberMessage(deleted ? 'A solicitação foi excluída, mas não foi possível recarregar a lista. Clique em Atualizar pedidos.' : error.message, true);
      if (!deleted) buttons.forEach(item => { item.disabled = false; });
    }
  }
  async function logout(event) {
    const button = event?.currentTarget;
    if (button) button.disabled = true;
    try {
      const result = await api('/api/auth/logout', {method:'POST', body:'{}'});
      lockGate('Acesso encerrado.', 'Voltando à entrada.', {login:true});
      global.location.assign(logoutDestination(result));
    } catch (error) {
      if (error.status === 401 || error.status === 403) { global.location.assign('/'); return; }
      setMessage('Não foi possível encerrar o acesso. Tente novamente.', true);
      if ($('teamGate') && !$('teamGate').hidden) $('teamGateText').textContent = 'Não foi possível encerrar o acesso. Confira a conexão e tente novamente.';
      if (button) button.disabled = false;
    }
  }
  async function copyLink() {
    const link = new URL('/', global.location.origin).href;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(link);
      $('teamCopyFallback').hidden = true;
      setMessage('Link copiado. Somente as pessoas autorizadas poderão consultar o relatório.');
    } catch {
      const input = $('teamLinkInput');
      $('teamCopyFallback').hidden = false;
      input.value = link;
      input.focus();
      input.select();
      setMessage('O link está selecionado abaixo. Copie e compartilhe com a equipe autorizada.');
    }
  }

  async function boot() {
    if (!app) { lockGate('Não foi possível abrir o painel.', 'Atualize a página e tente novamente.', {retry:false}); return; }
    body.classList.remove('team-denied');
    body.classList.add('team-session-pending');
    $('teamGate').hidden = false;
    $('teamGateTitle').textContent = 'Confirmando seu acesso…';
    $('teamGateText').textContent = 'Aguarde enquanto verificamos seu acesso.';
    $('teamLoginLink').hidden = $('teamChangeAccount').hidden = $('teamRetrySession').hidden = true;
    try {
      const result = await api('/api/session');
      if (!isApprovedSession(result)) {
        const pending = accessStatus(result) === 'pending';
        const code = result.requestCode || result.code || '';
        lockGate(pending ? 'Seu pedido está aguardando aprovação.' : 'Acesso não liberado.', pending ? 'A administração precisa aprovar sua solicitação.' + (code ? ' Código do pedido: ' + code + '.' : '') : 'Volte à entrada para consultar a situação do seu acesso.', {changeAccount:Boolean(result.authenticated), login:true, retry:pending});
        return;
      }
      session = result;
      sessionVersion++;
      lastSessionCheckAt = Date.now();
      startSessionWatch();
      publishedMeta = session.reportMeta || null;
      body.classList.remove('team-session-pending', 'team-denied');
      body.classList.add('team-authenticated', result.role === 'admin' ? 'team-admin' : result.role === 'editor' ? 'team-editor' : result.role === 'reviewer' ? 'team-reviewer' : 'team-viewer');
      $('teamGate').hidden = true;
      updateProfile();
      if (!canUpdateBases()) {
        app.state.bd = app.state.control = null;
        ['openImports','emptyImport','demoButton','runAnalysis','clearFiles','bdFile','controlFile'].forEach(id => { const el = $(id); if (el) { el.hidden = true; el.disabled = true; } });
      }
      if ($('demoButton')) $('demoButton').hidden = true;
      if ($('demoBanner')) $('demoBanner').hidden = true;
      if (session.reportMeta?.asOf && /^\d{4}-\d{2}-\d{2}$/.test(session.reportMeta.asOf)) $('asOf').value = session.reportMeta.asOf;
      app.setServerLoader(loadReport);
      refreshControls();
      await loadReport(app.getOptions());
      startClientMaintenance();
    } catch (error) {
      const isAuth = error.status === 401 || error.status === 403;
      lockGate(error.status === 401 ? 'Entre para continuar.' : error.status === 403 ? 'Acesso não liberado.' : 'Não foi possível confirmar seu acesso.', error.message, {login:isAuth, changeAccount:isAuth, retry:!isAuth || error.status === 403});
    }
  }

  async function setCorrectionProgress(payload){
    if(!canMarkProgress()||hasDraft())throw new Error('As marcações exigem perfil Admin, Atualizar bases ou Conferente e uma versão publicada.');
    const version=sessionVersion,user=session.userId,role=session.role;
    const current=()=>version===sessionVersion&&session?.userId===user&&session?.role===role&&canMarkProgress()&&!hasDraft();
    const cancelled=()=>Object.assign(new Error('A marcação foi interrompida porque seu acesso mudou.'),{name:'AbortError'});
    reportCache.clear();
    try{const result=await api('/api/correction-progress',{method:'POST',body:JSON.stringify(payload)});if(!current())throw cancelled();return result;}
    catch(error){if(!current())throw cancelled();throw error;}
  }

  async function getMaterialInputs(){
    const version=sessionVersion,user=session?.userId;
    if(!isApprovedSession(session))throw new Error('Entre para consultar os materiais.');
    const result=await api('/api/material-inputs');
    if(version!==sessionVersion||user!==session?.userId||!isApprovedSession(session))throw Object.assign(new Error('O acesso mudou.'),{name:'AbortError'});
    return result;
  }
  async function saveMaterialInputs(payload){
    const version=sessionVersion,user=session?.userId;
    if(!isApprovedSession(session)||!canUpdateBases())throw new Error('Somente Admin ou Atualizar bases pode salvar os campos manuais.');
    const result=await api('/api/material-inputs',{method:'POST',body:JSON.stringify(payload)});
    if(version!==sessionVersion||user!==session?.userId||!isApprovedSession(session)||!canUpdateBases())throw Object.assign(new Error('O acesso mudou.'),{name:'AbortError'});
    return result;
  }
  async function selfProfileRequest(options,path='/api/profile/self'){
    if(!isApprovedSession(session))throw new Error('Entre para consultar ou salvar seu perfil.');
    const version=sessionVersion,user=session.userId,role=session.role;
    const current=()=>version===sessionVersion&&session?.userId===user&&session?.role===role&&isApprovedSession(session);
    const cancelled=()=>Object.assign(new Error('A operação do perfil foi interrompida porque seu acesso mudou.'),{name:'AbortError'});
    try{
      const result=await api(path,options);
      if(!current())throw cancelled();
      return result;
    }catch(error){if(!current())throw cancelled();throw error;}
  }
  function getSelfProfile(){return selfProfileRequest();}
  function getProfileManagers(){return selfProfileRequest(undefined,'/api/profile/managers');}
  function getOrganization(){if(session?.role!=='admin')return Promise.reject(new Error('Apenas administradores podem consultar o organograma.'));return selfProfileRequest(undefined,'/api/organization');}
  function memberProfileRequest(userId,options){
    if(session?.role!=='admin')return Promise.reject(new Error('Apenas administradores podem editar os dados da equipe.'));
    if(typeof userId!=='string'||!userId.trim())return Promise.reject(new Error('Selecione a pessoa para editar.'));
    return selfProfileRequest(options,'/api/profile/member?userId='+encodeURIComponent(userId));
  }
  function getMemberProfile(userId){return memberProfileRequest(userId);}
  function saveMemberProfile(userId,payload){
    const editable=payload?.profile||{},profile={};
    for(const field of ['name','employeeId','jobTitle','department','unit','managerId','managerName','avatarDataUrl','showInOrganization'])if(Object.prototype.hasOwnProperty.call(editable,field))profile[field]=editable[field];
    return memberProfileRequest(userId,{method:'PUT',body:JSON.stringify({revision:payload?.revision??null,profile})});
  }
  function saveSelfProfile(payload){
    const editable=payload?.profile||{},profile={};
    for(const field of ['name','employeeId','jobTitle','department','unit','avatarDataUrl','keepMenuOpen','managerId','managerName']){
      if(Object.prototype.hasOwnProperty.call(editable,field))profile[field]=editable[field];
    }
    return selfProfileRequest({method:'PUT',body:JSON.stringify({revision:payload?.revision??null,profile})});
  }
  createUI();
  global.MinervaTeam = {refresh:() => {reportCache.clear();return loadReport(app.getOptions());}, setCorrectionProgress, getMaterialInputs, saveMaterialInputs, getSelfProfile, saveSelfProfile, getProfileManagers, getOrganization, openMembers, getMemberProfile, saveMemberProfile, copyLink, logout, getProfile:() => {const profile=publicProfile(session);return profile?{...profile,id:session.userId||''}:null;}};
  boot();
})(typeof window !== 'undefined' ? window : globalThis);
