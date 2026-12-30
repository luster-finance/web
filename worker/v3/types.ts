// SQL results used by the V3 index queries. SELECT projections only read the columns they request.
export interface IndexRow {
  key: string
  value: string
  n: number
  indexed: number
  minted: number
  in_escrow: number
  serial: number
  id: string
  owner: string | null
  name: string | null
  uri: string
  collection: string | null
  metadata: string | null
  metadata_error: string | null
  updated_slot: number
  last_signature: string | null
  signature: string
  from_owner: string | null
  to_owner: string | null
  kind: string
  slot: number
  block_time: number | null
  ok: number
  assets: string
  asset: string
  address: string
  misses: number
  metadata_retry_at: number
}
export type Binding = string | number | null
export type IndexResult = {
  success?: boolean
  meta?: { changes?: number }
  results?: IndexRow[]
}
export interface Statement {
  bind(...values: Binding[]): Statement
  first(): Promise<IndexRow | null>
  all(): Promise<{ results: IndexRow[] }>
  run(): Promise<IndexResult>
}
export interface IndexDb {
  prepare(sql: string): Statement
  batch(statements: Statement[]): Promise<IndexResult[]>
}
export interface IndexEnv {
  INDEX_DB?: IndexDb
  V3_PROGRAM_ID?: string
  V3_RPC_URLS?: string
  ASSETS?: { fetch(request: Request): Promise<Response> }
}
export interface IndexContext {
  local?: boolean
  waitUntil(task: Promise<unknown>): void
}
export type Instruction = { programIdIndex: number; accounts: number[]; data: string }
export type ChainTransaction = {
  slot: number
  blockTime?: number | null
  version?: "legacy" | number
  transaction: { message: { accountKeys: string[]; instructions: Instruction[] } }
  meta?: {
    err?: unknown
    loadedAddresses?: { writable: string[]; readonly: string[] }
    innerInstructions?: { index: number; instructions: Instruction[] }[]
    logMessages?: string[]
  }
}
export type AccountData = { data: [string, string]; owner: string }
export type RpcCall = [string, unknown[]]
export interface Rpc {
  call(method: string, params: unknown[]): Promise<unknown>
  batch: (calls: RpcCall[]) => Promise<unknown[]>
}
