import { assembleSummary, lastDays } from './metricsCore.mjs'
import { sql as defaultSql } from './db.mjs'

export function createMetricsStore(query = defaultSql) {
  return {
    async record(event) {
      const rows = await query(
        `insert into metric_events
          (day, visitor_hash, session_key, event_type, platform, install_mode, dedupe_key)
         values ($1::date, $2, $3, $4, $5, $6, $7)
         on conflict (dedupe_key) do nothing
         returning id`,
        [
          event.day,
          event.visitorHash,
          event.sessionKey,
          event.eventType,
          event.platform,
          event.installMode,
          event.dedupeKey,
        ],
      )
      return { stored: rows.length > 0 }
    },

    async summary(now = new Date()) {
      const start = lastDays(now, 14)[0]
      const rows = await query(
        `select 'total' as kind, event_type, null::text as day, null::text as platform, null::text as install_mode, null::text as visitor_hash, count(*)::int as count
           from metric_events
          where event_type <> 'visit'
          group by event_type
         union all
         select 'total', 'visit', null, null, null, null, count(*)::int
           from metric_events
          where event_type = 'visit'
         union all
         select 'total', 'active_users', null, null, null, null, count(distinct visitor_hash)::int
           from metric_events
         union all
         select 'total', 'installs', null, null, null, null, count(distinct visitor_hash)::int
           from metric_events
          where event_type in ('app_installed', 'install_accepted', 'standalone_launch')
         union all
         select 'total', 'standalone_devices', null, null, null, null, count(distinct visitor_hash)::int
           from metric_events
          where event_type = 'standalone_launch'
         union all
         select 'daily', event_type, day::text, null, null, null, count(*)::int
           from metric_events
          where day >= $1::date and event_type <> 'visit'
          group by day, event_type
         union all
         select 'daily', 'visit', day::text, null, null, null, count(*)::int
           from metric_events
          where day >= $1::date and event_type = 'visit'
          group by day
         union all
         select 'daily', 'active_users', day::text, null, null, null, count(distinct visitor_hash)::int
           from metric_events
          where day >= $1::date
          group by day
         union all
         select 'daily', 'installs', day::text, null, null, null, count(distinct visitor_hash)::int
           from metric_events
          where day >= $1::date and event_type in ('app_installed', 'install_accepted', 'standalone_launch')
          group by day
         union all
         select 'platform', event_type, null, platform, null, null, count(*)::int
           from metric_events
          where event_type in ('visit', 'standalone_launch')
          group by platform, event_type
         union all
         select 'platform', 'active_users', null, platform, null, null, count(distinct visitor_hash)::int
           from metric_events
          group by platform
         union all
         select 'mode', event_type, null, null, install_mode, null, count(*)::int
           from metric_events
          where event_type in ('visit', 'standalone_launch')
          group by install_mode, event_type`,
        [start],
      )
      return assembleSummary(rows, now)
    },
  }
}
