export function getLanRemoteMobileHtml(sessionToken: string | null = null): string {
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>HHC Presenter Remote</title>
  <style>
    body{font-family:system-ui;margin:0;background:#111;color:#fff}
    main{display:grid;gap:12px;padding:16px}
    button{font-size:20px;padding:16px;border-radius:10px;border:0}
  </style>
</head>
<body>
  <main>
    <button data-command="presentation:prev">Previous</button>
    <button data-command="presentation:next">Next</button>
    <input id="jumpIndex" type="number" min="1" value="1" aria-label="Jump item number">
    <button data-command="presentation:jump">Jump</button>
    <button data-command="timer:start">Start Timer</button>
    <button data-command="timer:pause">Pause Timer</button>
    <button data-command="timer:reset">Reset Timer</button>
    <button data-command="stopwatch:start">Start Stopwatch</button>
    <button data-command="stopwatch:pause">Pause Stopwatch</button>
    <button data-command="stopwatch:reset">Reset Stopwatch</button>
    <pre id="state">Disconnected</pre>
  </main>
  <script>
    const state = document.getElementById('state')
    const sessionToken = ${JSON.stringify(sessionToken)}
    const buttons = document.querySelectorAll('button')
    const supported = typeof window.crypto?.getRandomValues === 'function' && typeof fetch === 'function'
    let revision
    function enableCommands(enabled) {
      buttons.forEach(button => { button.disabled = !enabled })
    }
    enableCommands(false)
    async function postCommand(type) {
      const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)),
        byte => byte.toString(16).padStart(2, '0')).join('')
      const command = type.startsWith('timer:')
        ? { requestId, type: 'timer:command', command: { type: type.slice(6) } }
        : type.startsWith('stopwatch:')
          ? { requestId, type: 'timer:command', command: { type: type.slice(10) + 'Stopwatch' } }
          : type === 'presentation:jump'
            ? { requestId, type, requiredRevision: revision, index: Math.max(0, Number(document.getElementById('jumpIndex').value) - 1) }
            : { requestId, type }
      const response = await fetch('/command', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-hhc-presenter-session': sessionToken },
        body: JSON.stringify(command)
      })
      state.textContent = JSON.stringify(await response.json(), null, 2)
    }
    async function refreshState() {
      const response = await fetch('/state', { headers: { 'x-hhc-presenter-session': sessionToken } })
      if (!response.ok) throw new Error(response.status === 401 ? 'Pair again to reconnect' : 'Disconnected')
      const result = await response.json()
      revision = result.snapshot?.revision
      state.textContent = JSON.stringify(result, null, 2)
      enableCommands(true)
    }
    buttons.forEach(button => {
      button.onclick = () => postCommand(button.dataset.command).catch(error => {
        state.textContent = error.message
      })
    })
    async function pollState() {
      try {
        if (!supported) {
          state.textContent = 'Secure random IDs or network requests are unavailable. Use a supported browser.'
          return
        }
        await refreshState()
      } catch (error) {
        enableCommands(false)
        state.textContent = error.message
      }
      setTimeout(pollState, 1000)
    }
    pollState()
  </script>
</body>
</html>`
}
