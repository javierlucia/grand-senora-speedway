-- Tickets enlazados a un canal privado de Discord
ALTER TABLE tickets ADD COLUMN category TEXT NOT NULL DEFAULT 'soporte';
ALTER TABLE tickets ADD COLUMN channel_id TEXT;
ALTER TABLE tickets ADD COLUMN last_msg_id TEXT;
ALTER TABLE tickets ADD COLUMN synced_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ticket_messages ADD COLUMN discord_msg_id TEXT;
ALTER TABLE ticket_messages ADD COLUMN source TEXT NOT NULL DEFAULT 'web';
CREATE UNIQUE INDEX idx_tm_discord ON ticket_messages(discord_msg_id) WHERE discord_msg_id IS NOT NULL;
CREATE INDEX idx_tickets_channel ON tickets(channel_id);
