const icons = {
  route: '<circle cx="6" cy="6" r="2"/><circle cx="18" cy="18" r="2"/><path d="M9 6h6a3 3 0 0 1 0 6H9a3 3 0 0 0 0 6h6"/>',
  link: '<path d="M10 13a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7l-1.7 1.7m2.4 4.6a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7l1.7-1.7"/>',
  shield: '<path d="M12 22s7-3.5 7-10V5l-7-3-7 3v7c0 6.5 7 10 7 10Z"/><path d="m9 12 2 2 4-4"/>',
  book: '<path d="M5 19V5a2 2 0 0 1 2-2h12v18H7a2 2 0 0 1 0-4h12M9 7h6m-6 4h4"/>',
  globe: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  logout: '<path d="M11 4H5v16h6m2-4 4-4-4-4m-4 4h11"/>',
  plus: '<path d="M12 5v14m-7-7h14"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h2"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m7 9 3 3-3 3m6 0h4"/>',
  key: '<circle cx="16" cy="8" r="4.5"/><path d="m12.8 11.2-9 9m3.2-3.2 2 2m.5-4.5 2 2"/>',
  send: '<path d="m21 3-6 18-4-8-8-4 18-6ZM11 13 21 3"/>',
  search: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 4 4"/>',
  edit: '<path d="m14 6 4 4m-8 8-5 1 1-5L16.5 3.5a2.8 2.8 0 0 1 4 4L10 18Z"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3m-9 0 1 13h10l1-13m-8 4v5m4-5v5"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  chevron: '<path d="m10 6 6 6-6 6"/>',
  'arrow-right': '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  external: '<path d="M13 4h7v7m0-7-9 9m7 0v7H4V6h7"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  appearance: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17Z" fill="currentColor" stroke="none"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19m0-14-1.5 1.5m-11 11L5 19"/>',
  moon: '<path d="M20.5 14A8.5 8.5 0 0 1 10 3.5 8.5 8.5 0 1 0 20.5 14Z"/>',
  monitor: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/>',
}

const $ = (id) => document.getElementById(id)
const pages = document.querySelectorAll('[data-page]')
const navigation = document.querySelectorAll('[data-nav]')
const dialogs = document.querySelectorAll('dialog')
const loginForm = $('login-form')
const editorForm = $('editor-form')
const appearanceForm = $('appearance-form')
const allowForm = $('allow-form')
const deleteForm = $('delete-form')
const signingDialog = $('inbound-signing')
const signingContent = $('inbound-content')
const signingKey = $('inbound-key')
const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
const htmlEntities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
let relays = []
let baseUrl = window.location.origin
let activeId = null
let signingState = null
let signingLoad = null

function icon(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`
}

for (const element of document.querySelectorAll('[data-icon]')) element.innerHTML = icon(element.dataset.icon)

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => htmlEntities[character])
}

async function api(path, { method = 'GET', body } = {}) {
  const headers = { 'X-Relay-Admin': '1' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await fetch(path, { method, headers, body: JSON.stringify(body) })
  const data = await response.json()
  if (!response.ok) {
    if (response.status === 401 && path !== '/api/login') showLogin()
    const message = data.upstreamCode === undefined ? data.msg : `${data.msg}（飞书 ${data.upstreamCode}）`
    const error = new Error(message)
    error.status = response.status
    throw error
  }
  return data
}

function errorMessage(error) {
  return error.status ? error.message : '无法连接中转服务，请稍后重试。'
}

function setError(element, message = '') {
  element.textContent = message
  element.hidden = !message
}

function showLogin() {
  for (const dialog of dialogs) dialog.close()
  relays = []
  activeId = null
  $('relay-list').replaceChildren()
  $('access-list').replaceChildren()
  $('relay-url').value = ''
  $('relay-search').value = ''
  $('toasts').replaceChildren()
  editorForm.reset()
  $('workspace').hidden = true
  $('startup').hidden = true
  $('login-view').hidden = false
  loginForm.elements.password.focus()
}

async function loadWorkspace() {
  const data = await api('/api/relays')
  relays = data.relays
  baseUrl = data.publicBaseUrl || window.location.origin
  $('instance-host').textContent = new URL(baseUrl).host
  $('instance-host').title = baseUrl
  $('client-ip').textContent = data.clientIp || '未识别'
  renderLists()
  selectPage()
  $('startup').hidden = true
  $('login-view').hidden = true
  $('workspace').hidden = false
}

function selectPage() {
  const hash = window.location.hash.slice(1)
  const current = ['access', 'guide'].includes(hash) ? hash : 'relays'
  for (const page of pages) page.hidden = page.dataset.page !== current
  for (const item of navigation) {
    if (item.dataset.nav === current) item.setAttribute('aria-current', 'page')
    else item.removeAttribute('aria-current')
  }
}

function relayUrl(relay) {
  return `${baseUrl}${relay.path}`
}

function ruleLabel(relay) {
  return relay.allowlist.length ? `${relay.allowlist.length} 条规则` : '不限 IP'
}

function emptyState(symbol, title, description, create = false) {
  return `<div class="empty">
    <div class="empty-icon">${icon(symbol)}</div>
    <h3>${title}</h3>
    <p>${description}</p>
    ${create ? `<button class="button secondary" type="button" data-action="create">${icon('plus')}新建第一个中转</button>` : ''}
  </div>`
}

function renderRelayRows() {
  const search = $('relay-search').value.trim().toLowerCase()
  const visible = relays.filter((relay) => `${relay.name} ${relayUrl(relay)}`.toLowerCase().includes(search))
  $('relay-count').textContent = relays.length
  $('relay-count').hidden = !relays.length
  $('search-label').hidden = !relays.length
  if (!relays.length) {
    $('relay-list').innerHTML = emptyState('link', '还没有中转地址', '填写飞书 Webhook，生成第一个中转地址。', true)
    return
  }
  if (!visible.length) {
    $('relay-list').innerHTML = emptyState('search', '没有匹配的地址', '试试其他名称或地址片段。')
    return
  }

  $('relay-list').innerHTML = `<table class="relay-table">
    <thead><tr><th scope="col">名称</th><th scope="col">中转地址</th><th scope="col">访问权限</th><th scope="col">操作</th></tr></thead>
    <tbody>${visible.map((relay) => {
      const name = escapeHtml(relay.name)
      const url = relayUrl(relay)
      const preview = escapeHtml(`${url.slice(url.indexOf('://') + 3, -26)}…${url.slice(-5)}`)
      return `<tr data-id="${escapeHtml(relay.id)}">
        <td class="name-cell"><span class="cell-icon">${icon('link')}</span><strong>${name}</strong></td>
        <td class="url-cell"><code>${preview}</code></td>
        <td class="rules-cell"><span class="rule-chip ${relay.allowlist.length ? 'restricted' : ''}">${icon(relay.allowlist.length ? 'shield' : 'globe')}${ruleLabel(relay)}</span></td>
        <td class="table-actions"><button class="button small secondary" type="button" data-action="copy" aria-label="复制${name}的地址">${icon('copy')}复制</button>
        <button class="button small quiet" type="button" data-action="details" aria-label="管理${name}">管理${icon('chevron')}</button></td>
      </tr>`
    }).join('')}</tbody>
  </table>`
}

function renderAccessRows() {
  if (!relays.length) {
    $('access-list').innerHTML = emptyState('shield', '还没有可设置的地址', '新建中转后，可以在这里修改它的 IP 白名单。', true)
    return
  }
  $('access-list').innerHTML = `<div class="access-list">${relays.map((relay) => {
    const name = escapeHtml(relay.name)
    const rules = relay.allowlist.slice(0, 3).map((entry) => `<code>${escapeHtml(entry)}</code>`).join('')
    const extra = relay.allowlist.length > 3 ? `<span>另有 ${relay.allowlist.length - 3} 条</span>` : ''
    return `<article class="access-row" data-id="${escapeHtml(relay.id)}">
      <span class="cell-icon">${icon('link')}</span>
      <div><h3>${name}</h3><div class="access-rules">${rules ? rules + extra : '<span>不限来源 IP</span>'}</div></div>
      <button class="button small secondary" type="button" data-action="allow" aria-label="编辑${name}的 IP 白名单">${icon('edit')}编辑白名单</button>
    </article>`
  }).join('')}</div>`
}

function renderLists() {
  if (!relays.length) $('relay-search').value = ''
  renderRelayRows()
  renderAccessRows()
}

function toast(message, isError = false, dialog = null) {
  const element = document.createElement('div')
  element.className = `toast${isError ? ' toast-error' : ''}`
  element.innerHTML = icon(isError ? 'x' : 'check')
  const text = document.createElement('span')
  text.textContent = message
  element.append(text)
  if (dialog?.open) {
    element.classList.add('dialog-toast')
    element.setAttribute('role', 'status')
    dialog.querySelector('.dialog-toast')?.remove()
    dialog.append(element)
  } else {
    $('toasts').replaceChildren(element)
  }
  window.setTimeout(() => element.remove(), 3600)
}

function openDialog(dialog) {
  for (const other of dialogs) if (other !== dialog && other.open) other.close()
  dialog.querySelector('.dialog-toast')?.remove()
  if (!dialog.open) dialog.showModal()
}

function openAppearance() {
  const { palette, mode } = window.relayAppearance.get()
  appearanceForm.elements.palette.value = palette
  appearanceForm.elements.mode.value = mode
  openDialog($('appearance'))
}

appearanceForm.addEventListener('change', () => {
  window.relayAppearance.set(Object.fromEntries(new FormData(appearanceForm)))
})

function openEditor(relay) {
  editorForm.reset()
  editorForm.dataset.id = relay?.id ?? ''
  editorForm.elements.name.value = relay?.name ?? ''
  editorForm.elements.webhook.required = !relay
  editorForm.elements.secret.disabled = false
  $('new-allowlist').hidden = Boolean(relay)
  $('webhook-edit-hint').hidden = !relay
  $('clear-secret-row').hidden = !relay?.signatureEnabled
  $('secret-hint').textContent = relay?.signatureEnabled ? '已配置密钥。留空保留，填写新密钥可替换。' : '机器人启用签名校验时填写。留空使用无签名转发。'
  $('editor-title').textContent = relay ? '编辑机器人配置' : '新建中转'
  $('editor-submit').textContent = relay ? '保存配置' : '生成地址'
  setError(editorForm.querySelector('.form-error'))
  openDialog($('editor'))
  editorForm.elements.name.focus()
}

editorForm.elements.clearSecret.addEventListener('change', () => {
  editorForm.elements.secret.disabled = editorForm.elements.clearSecret.checked
})

function openDetails(relay) {
  activeId = relay.id
  $('details-title').textContent = relay.name
  $('details-date').textContent = `创建于 ${dateFormat.format(new Date(relay.createdAt))}`
  $('relay-url').value = relayUrl(relay)
  $('detail-signature').textContent = relay.signatureEnabled ? '已配置签名' : '无签名'
  $('detail-inbound').textContent = relay.inboundSigningEnabled ? '已启用' : '未启用'
  $('detail-rules').textContent = ruleLabel(relay)
  setError($('test-error'))
  openDialog($('details'))
}

function openAllowlist(relay) {
  allowForm.dataset.id = relay.id
  $('allow-name').textContent = relay.name
  allowForm.elements.allowlist.value = relay.allowlist.join('\n')
  setError(allowForm.querySelector('.form-error'))
  openDialog($('allowlist'))
}

async function copyText(value, input, prepareSelection) {
  try {
    await navigator.clipboard.writeText(value)
    return true
  } catch {
    prepareSelection()
    input.focus()
    input.select()
    try {
      return Boolean(document.execCommand?.('copy'))
    } catch {
      return false
    }
  }
}

async function copyRelay(relay) {
  const copied = await copyText(relayUrl(relay), $('relay-url'), () => {
    if (!$('details').open) openDetails(relay)
  })
  toast(copied ? '已复制中转地址' : '已选中完整地址，可手动复制。', false, $('details'))
}

function revealSigning(revealed) {
  signingKey.type = revealed ? 'text' : 'password'
  $('inbound-reveal').textContent = revealed ? '隐藏' : '显示'
  $('inbound-reveal').setAttribute('aria-expanded', String(revealed))
}

function renderSigning(signing, relay) {
  signingState = signing
  signingKey.value = signing?.secret ?? ''
  revealSigning(false)
  signingContent.hidden = !signing
  if (!signing) return

  relay.inboundSigningEnabled = signing.enabled
  const hasKey = Boolean(signing.secret)
  $('inbound-status').textContent = signing.enabled ? '已启用签名校验' : '未启用签名校验'
  $('inbound-status-help').textContent = signing.enabled
    ? '发送端须提供有效签名。'
    : (hasKey ? '把密钥配置到发送软件后，再启用校验。' : '生成密钥后即可配置发送软件。')
  $('inbound-generate').hidden = hasKey
  $('inbound-toggle').hidden = !hasKey
  $('inbound-toggle').textContent = signing.enabled ? '关闭校验' : '启用校验'
  $('inbound-toggle').dataset.operation = signing.enabled ? 'disable' : 'enable'
  $('inbound-key-settings').hidden = !hasKey
  $('inbound-previous').hidden = !signing.previousExpiresAt
  if (signing.previousExpiresAt) {
    $('inbound-expiry').textContent = `${dateFormat.format(signing.previousExpiresAt)} 到期。再次轮换会替换这把旧密钥。`
  }
}

async function loadSigning(relay) {
  const loading = Symbol()
  signingLoad = loading
  renderSigning(null)
  setError($('inbound-error'))
  $('inbound-loading').hidden = false
  try {
    const { signing } = await api(`/api/relays/${relay.id}/signing`)
    if (signingLoad === loading && signingDialog.open) renderSigning(signing, relay)
  } catch (error) {
    if (signingLoad === loading && signingDialog.open) setError($('inbound-error'), errorMessage(error))
  } finally {
    if (signingLoad === loading) $('inbound-loading').hidden = true
  }
}

function openSigning(relay) {
  $('inbound-name').textContent = relay.name
  $('inbound-grace').value = '3600'
  openDialog(signingDialog)
  return loadSigning(relay)
}

const signingConfirmations = {
  generate: '已生成中转密钥',
  enable: '已启用中转签名校验',
  disable: '已关闭中转签名校验',
  rotate: '密钥已轮换，请在发送软件里更新密钥。',
  'revoke-previous': '旧密钥已停用',
}

async function changeSigning(relay, action) {
  if (!signingState || signingContent.getAttribute('aria-busy') === 'true') return
  const controls = signingDialog.querySelectorAll('#inbound-content button, #inbound-grace, [data-action="signing-back"]')
  signingContent.setAttribute('aria-busy', 'true')
  for (const control of controls) control.disabled = true
  setError($('inbound-error'))
  try {
    const { signing } = await api(`/api/relays/${relay.id}/signing`, {
      method: 'POST',
      body: { action, revision: signingState.revision, graceSeconds: Number($('inbound-grace').value) },
    })
    if (signingDialog.open) {
      renderSigning(signing, relay)
      toast(signingConfirmations[action], false, signingDialog)
    }
  } catch (error) {
    if (signingDialog.open && error.status === 409) await loadSigning(relay)
    if (signingDialog.open) setError($('inbound-error'), errorMessage(error))
  } finally {
    signingContent.removeAttribute('aria-busy')
    for (const control of controls) control.disabled = false
  }
}

signingDialog.addEventListener('close', () => {
  if (!signingDialog.open) {
    signingLoad = null
    renderSigning(null)
  }
})

function upsertRelay(relay) {
  const existing = relays.findIndex((row) => row.id === relay.id)
  if (existing === -1) relays.unshift(relay)
  else relays[existing] = relay
  renderLists()
}

function submit(form, run) {
  const button = form.querySelector('button[type="submit"]')
  const errorElement = form.querySelector('.form-error')
  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    if (button.disabled) return
    const fields = Object.fromEntries(new FormData(form))
    setError(errorElement)
    button.disabled = true
    form.setAttribute('aria-busy', 'true')
    try {
      await run(fields, form.dataset.id)
    } catch (error) {
      setError(errorElement, errorMessage(error))
    } finally {
      button.disabled = false
      form.removeAttribute('aria-busy')
    }
  })
}

submit(loginForm, async (body) => {
  await api('/api/login', { method: 'POST', body })
  loginForm.reset()
  await loadWorkspace()
})

submit(editorForm, async (body, id) => {
  if (id) {
    delete body.allowlist
    if (!body.webhook.trim()) delete body.webhook
    if (body.clearSecret) body.secret = null
    else if (!body.secret?.trim()) delete body.secret
  }
  delete body.clearSecret
  const { relay } = await api(id ? `/api/relays/${id}` : '/api/relays', { method: id ? 'PATCH' : 'POST', body })
  if (!id) window.location.hash = 'relays'
  const editorOpen = $('editor').open
  editorForm.reset()
  upsertRelay(relay)
  if (editorOpen) openDetails(relay)
  toast(id ? '已保存机器人配置' : '中转地址已生成', false, $('details'))
})

submit(allowForm, async (body, id) => {
  const { relay } = await api(`/api/relays/${id}`, { method: 'PATCH', body })
  $('allowlist').close()
  upsertRelay(relay)
  toast('已保存 IP 白名单')
})

submit(deleteForm, async (_body, id) => {
  await api(`/api/relays/${id}`, { method: 'DELETE' })
  $('delete-dialog').close()
  relays = relays.filter((relay) => relay.id !== id)
  activeId = null
  $('relay-url').value = ''
  renderLists()
  toast('已删除中转地址')
})

async function sendTest(relay, button) {
  button.disabled = true
  $('test-label').textContent = '发送中…'
  setError($('test-error'))
  try {
    await api(`/api/relays/${relay.id}/test`, { method: 'POST' })
    toast(`已向「${relay.name}」发送测试`, false, activeId === relay.id ? $('details') : null)
  } catch (error) {
    if (error.status === 401) return
    if ($('details').open && activeId === relay.id) setError($('test-error'), errorMessage(error))
    else toast(errorMessage(error), true)
  } finally {
    button.disabled = false
    $('test-label').textContent = '发送测试'
  }
}

const actions = {
  retry: () => window.location.reload(),
  appearance: openAppearance,
  create: () => openEditor(),
  close: (button) => {
    const dialog = button.closest('dialog')
    if (!dialog.querySelector('[aria-busy="true"]')) dialog.close()
  },
  logout: async (button) => {
    button.disabled = true
    try {
      await api('/api/logout', { method: 'POST' })
      showLogin()
    } catch (error) {
      if (error.status !== 401) toast(errorMessage(error), true)
    } finally {
      button.disabled = false
    }
  },
  details: (_button, relay) => openDetails(relay),
  copy: (_button, relay) => copyRelay(relay),
  'copy-detail': (_button, relay) => copyRelay(relay),
  'edit-details': (_button, relay) => openEditor(relay),
  signing: (_button, relay) => openSigning(relay),
  'signing-back': (_button, relay) => openDetails(relay),
  'change-signing': (button, relay) => changeSigning(relay, button.dataset.operation),
  'reveal-signing': () => revealSigning(signingKey.type === 'password'),
  'copy-signing': async () => {
    if (!signingState?.secret) return
    const copied = await copyText(signingState.secret, signingKey, () => revealSigning(true))
    if (signingDialog.open) toast(copied ? '已复制中转密钥' : '已选中密钥，可手动复制。', false, signingDialog)
  },
  allow: (_button, relay) => openAllowlist(relay),
  'allow-details': (_button, relay) => openAllowlist(relay),
  test: (button, relay) => sendTest(relay, button),
  'ask-delete': (_button, relay) => {
    deleteForm.dataset.id = relay.id
    $('delete-name').textContent = relay.name
    setError(deleteForm.querySelector('.form-error'))
    openDialog($('delete-dialog'))
  },
}

document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-action]')
  if (!button || button.disabled) return
  const action = button.dataset.action
  const id = button.closest('[data-id]')?.dataset.id ?? activeId
  const relay = relays.find((row) => row.id === id)
  if (!relay && !['retry', 'appearance', 'create', 'close', 'logout'].includes(action)) return
  actions[action](button, relay)
})

for (const dialog of dialogs) {
  dialog.addEventListener('cancel', (event) => {
    if (dialog.querySelector('[aria-busy="true"]')) event.preventDefault()
  })
}

$('relay-search').addEventListener('input', renderRelayRows)
window.addEventListener('hashchange', selectPage)
loadWorkspace().catch((error) => {
  if (error.status === 401) return
  $('startup-message').textContent = errorMessage(error)
  $('startup-retry').hidden = false
})
