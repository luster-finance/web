const key = "luster-session-hint"

export const sessionHintScript = `try{const hint=localStorage.getItem(${JSON.stringify(key)});if(hint==="in"||hint==="out")document.documentElement.dataset.sessionHint=hint}catch{}`

export function rememberSession(authenticated: boolean) {
  const hint = authenticated ? "in" : "out"
  document.documentElement.dataset.sessionHint = hint
  try {
    localStorage.setItem(key, hint)
  } catch {}
}
