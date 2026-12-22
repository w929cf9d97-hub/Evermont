CREATE TABLE IF NOT EXISTS servers (
  guild_id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  registered BOOLEAN NOT NULL DEFAULT FALSE,
  global_bans_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS server_config (
  guild_id TEXT PRIMARY KEY REFERENCES servers(guild_id) ON DELETE CASCADE,
  log_channel_id TEXT,
  notifications_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  case_logging_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  appeals_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  commands_enabled JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS staff_ranks (
  id BIGSERIAL PRIMARY KEY,
  guild_id TEXT NOT NULL REFERENCES servers(guild_id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  role_id TEXT,
  command_access TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(guild_id, name)
);
CREATE INDEX IF NOT EXISTS staff_ranks_guild_idx ON staff_ranks(guild_id);

CREATE TABLE IF NOT EXISTS staff_permissions (
  guild_id TEXT NOT NULL REFERENCES servers(guild_id) ON DELETE CASCADE,
  staff_rank_id BIGINT NOT NULL REFERENCES staff_ranks(id) ON DELETE CASCADE,
  command TEXT NOT NULL,
  granted_by TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(staff_rank_id, command)
);
CREATE INDEX IF NOT EXISTS staff_permissions_guild_idx ON staff_permissions(guild_id, command);

CREATE TABLE IF NOT EXISTS high_command_roles (
  guild_id TEXT NOT NULL REFERENCES servers(guild_id) ON DELETE CASCADE,
  role_id TEXT NOT NULL,
  command TEXT NOT NULL CHECK (command IN ('ban','timeout','disconnect','kick')),
  updated_by TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(guild_id, role_id, command)
);

CREATE TABLE IF NOT EXISTS moderation_cases (
  id BIGSERIAL PRIMARY KEY,
  case_id TEXT NOT NULL UNIQUE,
  interaction_id TEXT UNIQUE,
  guild_id TEXT NOT NULL REFERENCES servers(guild_id),
  target_id TEXT NOT NULL,
  moderator_id TEXT NOT NULL,
  action TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT 'No reason provided',
  scope TEXT NOT NULL DEFAULT 'server' CHECK (scope IN ('server','global')),
  status TEXT NOT NULL DEFAULT 'pending',
  enforcement_status JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS cases_guild_target_idx ON moderation_cases(guild_id, target_id, created_at DESC);
CREATE INDEX IF NOT EXISTS cases_target_idx ON moderation_cases(target_id, created_at DESC);
CREATE INDEX IF NOT EXISTS cases_action_idx ON moderation_cases(action, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS global_ban_target_once_idx
  ON moderation_cases(target_id) WHERE scope='global' AND action='ban' AND status IN ('pending','active');

CREATE TABLE IF NOT EXISTS global_moderation_records (
  case_id TEXT PRIMARY KEY REFERENCES moderation_cases(case_id) ON DELETE CASCADE,
  target_id TEXT NOT NULL,
  source_guild_id TEXT NOT NULL REFERENCES servers(guild_id),
  moderator_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS global_records_target_idx ON global_moderation_records(target_id, created_at DESC);

CREATE TABLE IF NOT EXISTS global_enforcement_attempts (
  id BIGSERIAL PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES global_moderation_records(case_id) ON DELETE CASCADE,
  guild_id TEXT NOT NULL REFERENCES servers(guild_id),
  status TEXT NOT NULL CHECK (status IN ('pending','success','failed','skipped')),
  details TEXT NOT NULL DEFAULT '',
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(case_id, guild_id)
);
CREATE INDEX IF NOT EXISTS enforcement_case_idx ON global_enforcement_attempts(case_id);

CREATE TABLE IF NOT EXISTS moderation_appeals (
  id BIGSERIAL PRIMARY KEY,
  appeal_id TEXT NOT NULL UNIQUE,
  case_id TEXT NOT NULL REFERENCES moderation_cases(case_id),
  guild_id TEXT NOT NULL REFERENCES servers(guild_id),
  applicant_id TEXT NOT NULL,
  explanation TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  staff_id TEXT,
  staff_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS appeals_guild_status_idx ON moderation_appeals(guild_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS appeals_applicant_idx ON moderation_appeals(applicant_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS pending_appeal_once_idx
  ON moderation_appeals(case_id, applicant_id) WHERE status='pending';

CREATE TABLE IF NOT EXISTS moderation_notifications (
  id BIGSERIAL PRIMARY KEY,
  guild_id TEXT NOT NULL REFERENCES servers(guild_id),
  case_id TEXT,
  channel_id TEXT,
  event TEXT NOT NULL,
  delivery_status TEXT NOT NULL DEFAULT 'pending',
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGSERIAL PRIMARY KEY,
  guild_id TEXT REFERENCES servers(guild_id) ON DELETE SET NULL,
  actor_id TEXT,
  event TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS audit_guild_idx ON audit_logs(guild_id, created_at DESC);

CREATE TABLE IF NOT EXISTS schema_migrations (
  filename TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
