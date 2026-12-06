CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    username TEXT NOT NULL,
    gender TEXT NOT NULL CHECK (gender IN ('male', 'female')),
    email TEXT,
    phone TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_key
    ON users (lower(username))
    WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS refresh_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    token_hash BYTEA NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS refresh_sessions_user_id_idx
    ON refresh_sessions (user_id);

CREATE TABLE IF NOT EXISTS rooms (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    type TEXT NOT NULL CHECK (type IN ('tajweed', 'hifz', 'murajaa', 'book', 'open')),
    creator_id UUID NOT NULL REFERENCES users(id),
    gender TEXT NOT NULL CHECK (gender IN ('male', 'female')),
    starts_at TIMESTAMPTZ,
    status TEXT NOT NULL CHECK (status IN ('scheduled', 'live', 'ended')),
    max_participants SMALLINT NOT NULL CHECK (max_participants BETWEEN 2 AND 50),
    visibility TEXT NOT NULL CHECK (visibility IN ('public', 'private')),
    invite_code_hash BYTEA,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS rooms_browse_idx
    ON rooms (gender, status, starts_at)
    WHERE visibility = 'public';

CREATE TABLE IF NOT EXISTS participants (
    room_id UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('host', 'cohost', 'reader', 'listener')),
    joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    left_at TIMESTAMPTZ,
    PRIMARY KEY (room_id, user_id)
);

CREATE INDEX IF NOT EXISTS participants_active_room_idx
    ON participants (room_id)
    WHERE left_at IS NULL;
