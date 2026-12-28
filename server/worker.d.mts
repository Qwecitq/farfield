// The test harness calls the real Worker through its standard Request/Response
// interface, with an in-memory Durable Object storage implementation.
export class FarfieldRoom {
  constructor(state: { storage: {
    get(key: string): Promise<unknown>
    put(key: string, value: unknown): Promise<void>
    setAlarm(at: number): Promise<void>
    deleteAlarm(): Promise<void>
  } }, env: unknown)
  fetch(request: Request): Promise<Response>
  alarm(): Promise<void>
}
declare const worker: { fetch(request: Request, env: unknown): Promise<Response> }
export default worker
