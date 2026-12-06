ALTER TABLE rooms
    ADD COLUMN IF NOT EXISTS muted_all BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE participants
    ADD COLUMN IF NOT EXISTS hand_raised_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS mic_active BOOLEAN NOT NULL DEFAULT FALSE;

CREATE UNIQUE INDEX IF NOT EXISTS participants_one_active_mic_per_room_idx
    ON participants (room_id)
    WHERE mic_active AND left_at IS NULL;

CREATE INDEX IF NOT EXISTS participants_hand_queue_idx
    ON participants (room_id, hand_raised_at)
    WHERE hand_raised_at IS NOT NULL AND left_at IS NULL;
