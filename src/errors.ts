export function errorDetails(value: unknown) {
  const e = typeof value === "object" && value !== null ? value : {}
  const logs = "logs" in e ? e.logs : "transactionLogs" in e ? e.transactionLogs : []
  return {
    message: "message" in e ? String(e.message) : "",
    code: "code" in e ? e.code : undefined,
    logs: Array.isArray(logs) ? logs : [],
  }
}
