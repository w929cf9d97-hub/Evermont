ALTER TABLE server_config
  ADD COLUMN IF NOT EXISTS announcement_channel_id TEXT;
