const labels = {
  'presentation:prev': ['Previous', '上一項', '上一项'],
  'presentation:next': ['Next', '下一項', '下一项'],
  'presentation:jump': ['Jump', '跳至指定項目', '跳至指定项目'],
  'timer:start': ['Start timer', '開始倒數', '开始倒计时'],
  'timer:pause': ['Pause timer', '暫停倒數', '暂停倒计时'],
  'timer:reset': ['Reset to preset time', '倒數回到原設定時間', '倒计时回到原设定时间'],
  'stopwatch:start': ['Start stopwatch', '開始碼錶', '开始秒表'],
  'stopwatch:pause': ['Pause stopwatch', '暫停碼錶', '暂停秒表'],
  'stopwatch:reset': ['Reset stopwatch to zero', '碼錶歸零', '秒表归零'],
  jump: ['Jump item number', '項目編號', '项目编号'],
  media: ['Media playlist', '媒體清單', '媒体列表'],
  empty: ['No media selected', '未選取媒體', '未选择媒体'],
  timer: ['Timer', '倒數', '倒计时'],
  stopwatch: ['Stopwatch', '碼錶', '秒表'],
  running: ['Running', '計時中', '计时中'],
  paused: ['Paused', '已暫停', '已暂停'],
  stopped: ['Stopped', '已停止', '已停止'],
  open: ['Projection window open', '投影視窗已開啟', '投影窗口已打开'],
  source_bible: ['Scripture', '聖經', '圣经'],
  source_camera: ['Camera', '擷取', '采集'],
  source_bulletin: ['Bulletin', '週報', '周报'],
  source_media: ['Media', '多媒體', '多媒体'],
  source_timer: ['Timer display', '計時器', '计时器'],
  source_unknown: ['Source unconfirmed', '來源未確認', '来源未确认'],
  closed: ['Projection window closed', '投影視窗已關閉', '投影窗口已关闭'],
  waiting: ['Waiting for Presenter', '等待主機狀態', '等待主机状态'],
  pending: ['Waiting for confirmation', '等待主機確認', '等待主机确认'],
  accepted: ['Accepted by Presenter', '主機已接受指令', '主机已接受指令'],
  rejected: ['Rejected by Presenter', '主機拒絕指令', '主机拒绝指令'],
  unconfirmed: ['Unconfirmed', '未收到確認', '未收到确认'],
  timeout: ['Timed out without confirmation', '逾時，未收到確認', '超时，未收到确认'],
  offline: ['Disconnected', '連線中斷', '连接中断'],
  pair: ['Pair again to reconnect', '請重新配對', '请重新配对'],
  unsupported: ['Use a supported browser', '請使用支援的瀏覽器', '请使用支持的浏览器']
}

export function getLanRemoteMobileHtml(sessionToken: string | null = null): string {
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>HHC Presenter Remote</title>
  <style>
    body{font-family:system-ui;margin:0;background:#111;color:#fff}
    main{display:grid;gap:12px;padding:16px;grid-template-columns:minmax(0,1fr)}
    button,input{font-size:18px;padding:12px;border-radius:10px;border:0;min-width:0}
    button:disabled{opacity:.7}
    header{position:sticky;top:0;background:#111;padding-block:6px;overflow-wrap:anywhere}
    #state{max-height:25vh;overflow:auto}
    #ack{color:#ffd47a;min-height:1.5em}
    @media(orientation:landscape){
      main{grid-template-columns:repeat(2,minmax(0,1fr))}
      header,[data-command$=":reset"]{grid-column:1/-1}
    }
  </style>
</head>
<body>
  <main>
    <header>
      <div id="state"></div>
      <div id="ack" role="status"></div>
    </header>
    <button data-command="presentation:prev" disabled></button>
    <button data-command="presentation:next" disabled></button>
    <input id="jumpIndex" type="number" min="1" value="1" required>
    <button data-command="presentation:jump" disabled></button>
    <button data-command="timer:start" disabled></button>
    <button data-command="timer:pause" disabled></button>
    <button data-command="timer:reset" disabled></button>
    <button data-command="stopwatch:start" disabled></button>
    <button data-command="stopwatch:pause" disabled></button>
    <button data-command="stopwatch:reset" disabled></button>
  </main>
  <script>
    const state = document.getElementById('state')
    const ack = document.getElementById('ack')
    const jump = document.getElementById('jumpIndex')
    const sessionToken = ${JSON.stringify(sessionToken)}
    const labels = ${JSON.stringify(labels)}
    const language = navigator.language
    const locale = /^zh/i.test(language) ? (/Hant|TW|HK|MO/i.test(language) ? 1 : 2) : 0
    document.documentElement.lang = ['en', 'zh-TW', 'zh-CN'][locale]
    const text = key => labels[key][locale]
    const buttons = document.querySelectorAll('button')
    buttons.forEach(button => { button.textContent = text(button.dataset.command) })
    jump.setAttribute('aria-label', text('jump'))
    state.textContent = text('waiting')
    const supported = typeof window.crypto?.getRandomValues === 'function' && typeof fetch === 'function' && typeof AbortController === 'function'
    let revision
    let pending = false
    let generation = 0
    function updateCommands() {
      buttons.forEach(button => { button.disabled = pending || revision === undefined })
    }
    async function request(path, command) {
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), 5000)
      try {
        const response = await fetch(path, {
          method: command ? 'POST' : 'GET',
          headers: { 'content-type': 'application/json', 'x-hhc-presenter-session': sessionToken },
          body: JSON.stringify(command),
          signal: controller.signal,
          cache: 'no-store'
        })
        if (!response.ok) throw new Error(response.status === 401 ? 'pair' : 'offline')
        return await response.json()
      } finally {
        clearTimeout(timeout)
      }
    }
    async function postCommand(type) {
      if (pending || revision === undefined) return
      if (type === 'presentation:jump' && !jump.reportValidity()) return
      const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)),
        byte => byte.toString(16).padStart(2, '0')).join('')
      const command = type.startsWith('timer:')
        ? { requestId, type: 'timer:command', command: { type: type.slice(6) } }
        : type.startsWith('stopwatch:')
          ? { requestId, type: 'timer:command', command: { type: type.slice(10) + 'Stopwatch' } }
          : type === 'presentation:jump'
            ? { requestId, type, requiredRevision: revision, index: jump.valueAsNumber - 1 }
            : { requestId, type }
      const show = key => { ack.textContent = text(type) + ' · ' + text(key) }
      pending = true
      generation++
      updateCommands()
      show('pending')
      try {
        const result = await request('/command', command)
        if (result?.requestId !== requestId) show('unconfirmed')
        else if (result.status === 'accepted') {
          show('accepted')
          revision = undefined
        }
        else if (result.status === 'rejected') show(result.reason === 'renderer-timeout' ? 'timeout' : 'rejected')
        else show('unconfirmed')
      } catch (error) {
        revision = undefined
        state.textContent = text(error.message === 'pair' ? 'pair' : 'offline')
        show(error.name === 'AbortError' ? 'timeout' : 'unconfirmed')
      } finally {
        pending = false
        updateCommands()
      }
    }
    function clock(seconds) {
      const value = Math.max(0, Math.floor(seconds))
      return Math.floor(value / 60) + ':' + String(value % 60).padStart(2, '0')
    }
    async function refreshState(epoch = generation) {
      const {snapshot} = await request('/state')
      if (epoch !== generation) return
      const valid = status => ['running', 'paused', 'stopped'].includes(status)
      if (!Number.isInteger(snapshot?.revision) || !valid(snapshot.timer?.status) || !valid(snapshot.stopwatch?.status)) {
        revision = undefined
        state.textContent = text('waiting')
        return
      }
      const {presentation, projection, timer, stopwatch} = snapshot
      const item = presentation.currentName
        ? text('media') + ' ' + (presentation.currentIndex + 1) + '/' + presentation.total + ' · ' + presentation.currentName
        : text('empty')
      state.textContent = [
        projection.isOpen ? text('open') + ' · ' + text('source_' + (projection.source || 'unknown')) : text('closed'), item,
        text('timer') + ' ' + clock(timer.remainingSeconds) + ' ' + text(timer.status),
        text('stopwatch') + ' ' + clock(stopwatch.elapsedMs / 1000) + ' ' + text(stopwatch.status)
      ].join(' · ')
      revision = snapshot.revision
    }
    buttons.forEach(button => { button.onclick = () => postCommand(button.dataset.command) })
    async function pollState() {
      if (!supported || !sessionToken) {
        state.textContent = text(!supported ? 'unsupported' : 'pair')
        return
      }
      const epoch = generation
      try {
        if (!pending) await refreshState()
      } catch (error) {
        if (epoch === generation) {
          revision = undefined
          state.textContent = text(error.message === 'pair' ? 'pair' : 'offline')
        }
      }
      updateCommands()
      setTimeout(pollState, 1000)
    }
    pollState()
  </script>
</body>
</html>`
}
