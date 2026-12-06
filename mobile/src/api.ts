import type {
  AudioRoomSession,
  AudioRoomState,
  Room,
  RoomType,
  Session,
  User,
} from "./types";

const API_URL = process.env.EXPO_PUBLIC_API_URL?.replace(/\/+$/, "");

type SessionPayload = {
  user: Session["user"];
  access_token: string;
  refresh_token: string;
  device_id: string;
};

type RoomPayload = {
  id: string;
  title: string;
  description: string;
  type: RoomType;
  status: Room["status"];
  starts_at: string | null;
  max_participants: number;
  participant_count: number;
};

function mapSession(payload: SessionPayload): Session {
  return {
    user: payload.user,
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token,
    deviceId: payload.device_id,
  };
}

function mapRoom(payload: RoomPayload): Room {
  return {
    id: payload.id,
    title: payload.title,
    description: payload.description,
    type: payload.type,
    status: payload.status,
    startsAt: payload.starts_at,
    maxParticipants: payload.max_participants,
    participantCount: payload.participant_count,
  };
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function request<T>(
  path: string,
  init?: RequestInit,
  accessToken?: string,
): Promise<T> {
  if (!API_URL) {
    throw new ApiError("عنوان الخادم غير مضبوط. أضف EXPO_PUBLIC_API_URL.", 0);
  }

  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        ...init?.headers,
      },
    });
  } catch {
    throw new ApiError("تعذر الاتصال بالخادم. تحقق من اتصال الإنترنت.", 0);
  }

  const payload = (await response.json().catch(() => ({}))) as {
    error?: string;
  };
  if (!response.ok) {
    const messages: Record<string, string> = {
      username_taken: "اسم المستخدم مستخدم بالفعل.",
      invalid_input: "تحقق من البيانات المدخلة.",
      unauthorized: "انتهت الجلسة. سجل الدخول مجدداً.",
      forbidden: "لا يمكنك الوصول إلى هذا المحتوى.",
      internal_error: "تعذر إكمال الطلب. حاول مجدداً.",
      livekit_not_configured: "خادم الصوت غير مهيأ بعد.",
      media_server_unavailable: "تعذر الاتصال بخادم الصوت. حاول مجدداً.",
      room_full: "اكتمل عدد المشاركين في هذا المجلس.",
      room_not_live: "هذا المجلس غير متاح الآن.",
      room_not_found: "لم يتم العثور على المجلس.",
      participant_not_found: "المشارك غير موجود في المجلس.",
      media_state_sync_failed: "تغيرت حالة المجلس لكن تعذر تحديث الصوت. أعد الاتصال بالمجلس.",
      cannot_raise_hand: "لا يمكن رفع اليد أثناء القراءة أو خارج المجلس.",
      host_must_end_or_not_in_room: "غادر المجلس أو أنهِه بصفتك المضيف.",
    };
    throw new ApiError(
      payload.error ? messages[payload.error] ?? payload.error : "حدث خطأ. حاول مجدداً.",
      response.status,
    );
  }
  return payload as T;
}

export async function register(
  username: string,
  gender: User["gender"],
  deviceId: string,
): Promise<Session> {
  const payload = await request<SessionPayload>("/api/v1/auth/register", {
    method: "POST",
    body: JSON.stringify({ username, gender, device_id: deviceId }),
  });
  return mapSession(payload);
}

export async function refreshSession(
  refreshToken: string,
  deviceId: string,
): Promise<Session> {
  const payload = await request<SessionPayload>("/api/v1/auth/refresh", {
    method: "POST",
    body: JSON.stringify({ refresh_token: refreshToken, device_id: deviceId }),
  });
  return mapSession(payload);
}

export async function listRooms(
  token: string,
  status: "live" | "upcoming",
  type: RoomType | "all",
): Promise<Room[]> {
  const query = new URLSearchParams({ status });
  if (type !== "all") query.set("type", type);
  const result = await request<{ rooms: RoomPayload[] }>(
    `/api/v1/rooms?${query.toString()}`,
    undefined,
    token,
  );
  return result.rooms.map(mapRoom);
}

export async function createRoom(
  token: string,
  input: {
    title: string;
    description: string;
    type: RoomType;
  },
): Promise<Room> {
  const room = await request<RoomPayload>(
    "/api/v1/rooms",
    { method: "POST", body: JSON.stringify(input) },
    token,
  );
  return mapRoom(room);
}

export async function joinAudioRoom(
  token: string,
  roomId: string,
  inviteCode = "",
): Promise<AudioRoomSession> {
  return request<AudioRoomSession>(
    `/api/v1/rooms/${encodeURIComponent(roomId)}/join`,
    {
      method: "POST",
      body: JSON.stringify({ invite_code: inviteCode }),
    },
    token,
  );
}

export async function leaveAudioRoom(token: string, roomId: string): Promise<void> {
  await request(
    `/api/v1/rooms/${encodeURIComponent(roomId)}/leave`,
    { method: "POST", body: "{}" },
    token,
  );
}

export async function setRaisedHand(
  token: string,
  roomId: string,
  raised: boolean,
): Promise<void> {
  await request(
    `/api/v1/rooms/${encodeURIComponent(roomId)}/hand`,
    { method: "POST", body: JSON.stringify({ raised }) },
    token,
  );
}

export async function passMicrophone(
  token: string,
  roomId: string,
  targetUserId: string,
): Promise<AudioRoomState> {
  return request<AudioRoomState>(
    `/api/v1/rooms/${encodeURIComponent(roomId)}/pass-mic`,
    { method: "POST", body: JSON.stringify({ target_user_id: targetUserId }) },
    token,
  );
}

export async function setMuteAll(
  token: string,
  roomId: string,
  muted: boolean,
): Promise<AudioRoomState> {
  return request<AudioRoomState>(
    `/api/v1/rooms/${encodeURIComponent(roomId)}/mute-all`,
    { method: "POST", body: JSON.stringify({ muted }) },
    token,
  );
}

export async function setCohost(
  token: string,
  roomId: string,
  userId: string,
  cohost: boolean,
): Promise<void> {
  await request(
    `/api/v1/rooms/${encodeURIComponent(roomId)}/participants/${encodeURIComponent(userId)}/cohost`,
    { method: "POST", body: JSON.stringify({ cohost }) },
    token,
  );
}

export async function kickParticipant(
  token: string,
  roomId: string,
  userId: string,
): Promise<void> {
  await request(
    `/api/v1/rooms/${encodeURIComponent(roomId)}/participants/${encodeURIComponent(userId)}/kick`,
    { method: "POST", body: "{}" },
    token,
  );
}

export async function endAudioRoom(token: string, roomId: string): Promise<void> {
  await request(
    `/api/v1/rooms/${encodeURIComponent(roomId)}/end`,
    { method: "POST", body: "{}" },
    token,
  );
}

export async function logout(token: string, refreshToken: string): Promise<void> {
  await request(
    "/api/v1/auth/logout",
    { method: "POST", body: JSON.stringify({ refresh_token: refreshToken }) },
    token,
  );
}
