import type { DesktopStatus } from '../core/types.ts'
import type { DesktopAction, DesktopBridge } from './types.ts'

const emptyStatus = (): DesktopStatus => ({
  available: false,
  trayActive: false,
  windowVisible: true,
  idleMs: 0,
  sleeping: false,
  presentationActive: false,
  lastWakeAt: null,
})

export class WebDesktopBridge implements DesktopBridge {
  readonly available = false
  private status: DesktopStatus = emptyStatus()
  private listeners = new Set<(action: DesktopAction) => void>()

  simulate( partial: Partial<DesktopStatus>): void {
    this.status = { ...this.status, ...partial, available: false }
  }

  async getStatus(): Promise<DesktopStatus> {
    return { ...this.status }
  }

  async setTrayTitle(_title: string): Promise<void> {
    return
  }

  async setWindowVisible(visible: boolean): Promise<void> {
    this.status = { ...this.status, windowVisible: visible }
  }

  onAction(handler: (action: DesktopAction) => void): () => void {
    this.listeners.add(handler)
    return () => this.listeners.delete(handler)
  }

  emit(action: DesktopAction): void {
    for (const listener of this.listeners) listener(action)
  }
}
