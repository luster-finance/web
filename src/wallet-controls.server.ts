// Wallet discovery and transaction construction run only in the browser.
export const mountWalletControls: typeof import("./wallet-controls").mountWalletControls =
  () => () => {}
export const mountShellControls: typeof import("./wallet-controls").mountShellControls =
  () => () => {}
