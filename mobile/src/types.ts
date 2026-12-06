export type Gender = "male" | "female";

export type RoomType =
  | "tajweed"
  | "hifz"
  | "murajaa"
  | "book"
  | "open";

export type Room = {
  id: string;
  title: string;
  description: string;
  type: RoomType;
  status: "live" | "scheduled";
  startsAt: string | null;
  maxParticipants: number;
  participantCount: number;
};

export type User = {
  id: string;
  username: string;
  gender: Gender;
};

export type Session = {
  user: User;
  accessToken: string;
  refreshToken: string;
  deviceId: string;
};

export type AudioRoomParticipant = {
  user_id: string;
  username: string;
  role: "host" | "cohost" | "reader" | "listener";
  mic_active: boolean;
  muted_all: boolean;
  hand_raised_at: string | null;
};

export type AudioRoomState = {
  room_id: string;
  title: string;
  type: RoomType;
  status: "live" | "ended";
  muted_all: boolean;
  self: AudioRoomParticipant;
  participants: AudioRoomParticipant[];
  hand_queue: AudioRoomParticipant[];
};

export type AudioRoomSession = {
  livekit_url: string;
  token: string;
  state: AudioRoomState;
};
