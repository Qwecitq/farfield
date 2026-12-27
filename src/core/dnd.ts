import type { DndPolicy, PermissionHealth, PlatformKind, ReminderStyle } from './types.ts'

export interface AlertDecision {
  playChime: boolean
  showOsNotification: boolean
  showInApp: boolean
  quietStatusOnly: boolean
  reason: string
}

export function decideAlert(input: {
  dndPolicy: DndPolicy
  dndActive: boolean
  presentationActive: boolean
  presentationPolicy: 'defer' | 'downgrade'
  muted: boolean
  chimeEnabled: boolean
  notificationsEnabled: boolean
  permissionGranted: boolean
  isPrimaryDevice: boolean
  tabVisible: boolean
  reminderStyle: ReminderStyle
}): AlertDecision {
  if (!input.isPrimaryDevice) {
    return {
      playChime: false,
      showOsNotification: false,
      showInApp: false,
      quietStatusOnly: true,
      reason: 'Another device holds the active lease.',
    }
  }

  if (input.presentationActive && input.presentationPolicy === 'defer') {
    return {
      playChime: false,
      showOsNotification: false,
      showInApp: false,
      quietStatusOnly: true,
      reason: 'Presentation or screen-share is active; alerts are deferred.',
    }
  }

  const respectDnd = input.dndPolicy === 'respect' && input.dndActive
  const presentationDowngrade = input.presentationActive && input.presentationPolicy === 'downgrade'

  if (respectDnd || presentationDowngrade) {
    return {
      playChime: false,
      showOsNotification: false,
      showInApp: input.tabVisible,
      quietStatusOnly: !input.tabVisible,
      reason: respectDnd
        ? 'Focus / Do Not Disturb is active; Farfield stays quiet and shows status only.'
        : 'Presentation mode is active; the reminder is downgraded to a quiet in-app cue.',
    }
  }

  return {
    playChime: input.chimeEnabled && !input.muted,
    showOsNotification:
      input.notificationsEnabled && input.permissionGranted && !input.tabVisible,
    showInApp: true,
    quietStatusOnly: false,
    reason: 'Primary device may alert.',
  }
}

export function permissionGuidance(platform: PlatformKind, health: PermissionHealth): string[] {
  const lines: string[] = []
  if (health.notifications === 'denied') {
    lines.push('Notifications are blocked. Re-enable them in system settings so background breaks can still reach you.')
  } else if (health.notifications === 'default') {
    lines.push('Notification permission has not been requested yet.')
  } else if (health.notifications === 'unsupported') {
    lines.push('This runtime cannot show system notifications.')
  }

  if (platform === 'windows') {
    lines.push('Windows: Settings → System → Notifications, and Focus Assist / Do Not Disturb. Allow Farfield, and decide whether Focus should silence banners.')
  } else if (platform === 'macos') {
    lines.push('macOS: System Settings → Notifications → Farfield, and Focus. Menu-bar alerts follow the current Focus unless you allow time-sensitive notifications.')
  } else if (platform === 'ios') {
    lines.push('iOS: Settings → Notifications → Farfield. Focus modes can hide banners; scheduled local notifications still appear in Notification Center.')
  } else if (platform === 'android') {
    lines.push('Android: App notifications and Do Not Disturb. Allow Farfield, and exempt it from DND only if you want breaks to interrupt.')
  } else {
    lines.push('Browser: allow notifications for this origin. Background tabs may be throttled; Farfield reconciles from timestamps when you return.')
  }

  if (health.dndActive) {
    lines.push('A Focus / DND state is currently active.')
  }
  return lines
}
