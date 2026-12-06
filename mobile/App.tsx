import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import { registerGlobals } from "@livekit/react-native";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert,
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  I18nManager,
  StatusBar as NativeStatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import AudioRoomScreen from "./src/AudioRoomScreen";
import {
  ApiError,
  createRoom,
  endAudioRoom,
  joinAudioRoom,
  kickParticipant,
  leaveAudioRoom,
  listRooms,
  logout,
  passMicrophone,
  refreshSession,
  register,
  setCohost,
  setMuteAll,
  setRaisedHand,
} from "./src/api";
import { palettes, type Palette } from "./src/theme";
import type {
  AudioRoomSession,
  Gender,
  Room,
  RoomType,
  Session,
} from "./src/types";

registerGlobals();
I18nManager.allowRTL(true);
I18nManager.forceRTL(true);

const DEVICE_KEY = "halka-device-id";
const REFRESH_KEY = "halka-refresh-token";
const types: Array<RoomType | "all"> = [
  "all",
  "tajweed",
  "hifz",
  "murajaa",
  "book",
  "open",
];
const typeNames: Record<RoomType | "all", string> = {
  all: "الكل",
  tajweed: "تجويد",
  hifz: "حفظ",
  murajaa: "مراجعة",
  book: "قراءة كتاب",
  open: "أخرى",
};

function messageOf(error: unknown): string {
  return error instanceof ApiError
    ? error.message
    : "حدث خطأ غير متوقع. حاول مجدداً.";
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [audioRoom, setAudioRoom] = useState<AudioRoomSession | null>(null);
  const [joiningRoomId, setJoiningRoomId] = useState("");
  const [loadingSession, setLoadingSession] = useState(true);
  const [canRetryRestore, setCanRetryRestore] = useState(false);
  const [screen, setScreen] = useState<"rooms" | "create">("rooms");
  const [gender, setGender] = useState<Gender>("male");
  const [username, setUsername] = useState("");
  const [tab, setTab] = useState<"live" | "upcoming">("upcoming");
  const [filter, setFilter] = useState<RoomType | "all">("all");
  const [rooms, setRooms] = useState<Room[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [roomTitle, setRoomTitle] = useState("");
  const [roomDescription, setRoomDescription] = useState("");
  const [roomType, setRoomType] = useState<RoomType>("tajweed");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const palette = useMemo(
    () => palettes[session?.user.gender ?? gender],
    [gender, session?.user.gender],
  );
  const styles = useMemo(() => makeStyles(palette), [palette]);

  const saveSession = useCallback(async (next: Session) => {
    await SecureStore.setItemAsync(DEVICE_KEY, next.deviceId);
    await SecureStore.setItemAsync(REFRESH_KEY, next.refreshToken);
    setSession(next);
  }, []);

  const restoreStoredSession = useCallback(async () => {
    setLoadingSession(true);
    setError("");
    try {
      const [deviceId, refreshToken] = await Promise.all([
        SecureStore.getItemAsync(DEVICE_KEY),
        SecureStore.getItemAsync(REFRESH_KEY),
      ]);
      if (!deviceId || !refreshToken) {
        setCanRetryRestore(false);
        return;
      }
      const next = await refreshSession(refreshToken, deviceId);
      await saveSession(next);
      setCanRetryRestore(false);
    } catch (restoreError) {
      if (restoreError instanceof ApiError && restoreError.status === 401) {
        await SecureStore.deleteItemAsync(REFRESH_KEY);
        setCanRetryRestore(false);
      } else {
        setCanRetryRestore(true);
      }
      setError(messageOf(restoreError));
    } finally {
      setLoadingSession(false);
    }
  }, [saveSession]);

  const withAuth = useCallback(
    async function withAuth<T>(action: (token: string) => Promise<T>): Promise<T> {
      if (!session) throw new ApiError("انتهت الجلسة. سجل الدخول مجدداً.", 401);
      try {
        return await action(session.accessToken);
      } catch (requestError) {
        if (!(requestError instanceof ApiError) || requestError.status !== 401) {
          throw requestError;
        }
        try {
          const next = await refreshSession(session.refreshToken, session.deviceId);
          await saveSession(next);
          return action(next.accessToken);
        } catch (refreshError) {
          if (refreshError instanceof ApiError && refreshError.status === 401) {
            await SecureStore.deleteItemAsync(REFRESH_KEY);
            setSession(null);
          }
          throw refreshError;
        }
      }
    },
    [saveSession, session],
  );

  useEffect(() => {
    void restoreStoredSession();
  }, [restoreStoredSession]);

  const loadRooms = useCallback(async (refresh = false) => {
    if (!session) return;
    setError("");
    if (refresh) setIsRefreshing(true);
    else setIsLoading(true);
    try {
      const current = await withAuth((token) => listRooms(token, tab, filter));
      setRooms(current);
    } catch (loadError) {
      setError(messageOf(loadError));
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [filter, session, tab, withAuth]);

  useEffect(() => {
    void loadRooms();
  }, [loadRooms]);

  const onRegister = async () => {
    const cleanName = username.trim();
    if (cleanName.length < 2 || cleanName.length > 32) {
      setError("يجب أن يتراوح اسم المستخدم بين حرفين و٣٢ حرفاً.");
      return;
    }
    setIsSubmitting(true);
    setError("");
    try {
      let deviceId = await SecureStore.getItemAsync(DEVICE_KEY);
      if (!deviceId) deviceId = Crypto.randomUUID();
      const next = await register(cleanName, gender, deviceId);
      await saveSession(next);
      setCanRetryRestore(false);
    } catch (registerError) {
      setError(messageOf(registerError));
    } finally {
      setIsSubmitting(false);
    }
  };

  const onCreateRoom = async () => {
    if (!session) return;
    if (roomTitle.trim().length < 3) {
      setError("اكتب عنواناً من ٣ أحرف على الأقل.");
      return;
    }
    setIsSubmitting(true);
    setError("");
    try {
      await withAuth((token) => createRoom(token, {
        title: roomTitle.trim(),
        description: roomDescription.trim(),
        type: roomType,
      }));
      setRoomTitle("");
      setRoomDescription("");
      setScreen("rooms");
      setTab("live");
      setFilter("all");
    } catch (createError) {
      setError(messageOf(createError));
    } finally {
      setIsSubmitting(false);
    }
  };

  const onJoinRoom = async (room: Room) => {
    if (!session) return;
    setJoiningRoomId(room.id);
    setError("");
    try {
      const joined = await withAuth((token) => joinAudioRoom(token, room.id));
      setAudioRoom(joined);
    } catch (joinError) {
      setError(messageOf(joinError));
    } finally {
      setJoiningRoomId("");
    }
  };

  const onExitAudioRoom = async (endRoom: boolean) => {
    if (!session || !audioRoom) return;
    const roomId = audioRoom.state.room_id;
    await withAuth((token) =>
      endRoom ? endAudioRoom(token, roomId) : leaveAudioRoom(token, roomId),
    );
    setAudioRoom(null);
    await loadRooms(true);
  };

  const onLogout = async () => {
    if (session) {
      try {
        await logout(session.accessToken, session.refreshToken);
      } catch {
        Alert.alert(
          "تعذر إنهاء الجلسة على الخادم",
          "تم حذف بيانات الجلسة من هذا الجهاز. أعد المحاولة عند توفر الاتصال.",
        );
      }
    }
    await SecureStore.deleteItemAsync(REFRESH_KEY);
    setCanRetryRestore(false);
    setSession(null);
    setRooms([]);
    setScreen("rooms");
    setError("");
  };

  if (loadingSession) {
    return (
      <View style={[styles.centered, { backgroundColor: palette.background }]}>
        <ActivityIndicator color={palette.accent} size="large" />
      </View>
    );
  }

  return (
    <View style={[styles.app, { backgroundColor: palette.background }]}>
      <NativeStatusBar barStyle="dark-content" />
      {session ? (
        audioRoom ? (
          <AudioRoomScreen
            audioRoom={audioRoom}
            onExit={onExitAudioRoom}
            onKick={(userId) =>
              withAuth((token) => kickParticipant(token, audioRoom.state.room_id, userId))
            }
            onMuteAll={(muted) =>
              withAuth((token) => setMuteAll(token, audioRoom.state.room_id, muted))
            }
            onPassMic={(userId) =>
              withAuth((token) => passMicrophone(token, audioRoom.state.room_id, userId))
            }
            onRaiseHand={(raised) =>
              withAuth((token) => setRaisedHand(token, audioRoom.state.room_id, raised))
            }
            onSetCohost={(userId, cohost) =>
              withAuth((token) =>
                setCohost(token, audioRoom.state.room_id, userId, cohost),
              )
            }
            palette={palette}
          />
        ) : screen === "rooms" ? (
          <RoomsScreen
            error={error}
            filter={filter}
            isLoading={isLoading}
            isRefreshing={isRefreshing}
            joiningRoomId={joiningRoomId}
            onCreate={() => {
              setError("");
              setScreen("create");
            }}
            onJoinRoom={onJoinRoom}
            onLogout={onLogout}
            onRefresh={() => void loadRooms(true)}
            onTab={(next) => {
              setTab(next);
              setError("");
            }}
            onType={setFilter}
            palette={palette}
            rooms={rooms}
            session={session}
            styles={styles}
            tab={tab}
          />
        ) : (
          <CreateRoomScreen
            error={error}
            isSubmitting={isSubmitting}
            onBack={() => {
              setScreen("rooms");
              setError("");
            }}
            onCreate={onCreateRoom}
            onType={setRoomType}
            palette={palette}
            roomDescription={roomDescription}
            roomTitle={roomTitle}
            setRoomDescription={setRoomDescription}
            setRoomTitle={setRoomTitle}
            roomType={roomType}
            styles={styles}
          />
        )
      ) : (
        <RegistrationScreen
          error={error}
          gender={gender}
          isSubmitting={isSubmitting}
          canRetryRestore={canRetryRestore}
          onGender={setGender}
          onRegister={onRegister}
          onRetryRestore={() => void restoreStoredSession()}
          palette={palette}
          setUsername={setUsername}
          styles={styles}
          username={username}
        />
      )}
    </View>
  );
}

function RegistrationScreen(props: {
  canRetryRestore: boolean;
  error: string;
  gender: Gender;
  isSubmitting: boolean;
  onGender: (gender: Gender) => void;
  onRegister: () => void;
  onRetryRestore: () => void;
  palette: Palette;
  setUsername: (username: string) => void;
  styles: ReturnType<typeof makeStyles>;
  username: string;
}) {
  const { styles, palette } = props;
  return (
    <ScrollView
      contentContainerStyle={styles.authContent}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.brandMark}><Text style={styles.brandGlyph}>ح</Text></View>
      <Text style={styles.brand}>حَلْقَة</Text>
      <Text style={styles.subtitle}>مجالس للقرآن والعلم</Text>
      <Text style={styles.heading}>أهلاً بك</Text>
      <Text style={styles.body}>أنشئ حسابك وابدأ رحلتك مع أهل القرآن</Text>

      <Text style={styles.label}>اسم المستخدم</Text>
      <TextInput
        accessibilityLabel="اسم المستخدم"
        autoCapitalize="none"
        maxLength={32}
        onChangeText={props.setUsername}
        placeholder="اختر اسماً"
        placeholderTextColor={palette.muted}
        style={styles.input}
        value={props.username}
      />
      <Text style={styles.label}>اختر مسارك</Text>
      <View style={styles.genderRow}>
        <GenderChoice
          active={props.gender === "male"}
          accent={palettes.male.accent}
          label="رجال"
          onPress={() => props.onGender("male")}
          styles={styles}
        />
        <GenderChoice
          active={props.gender === "female"}
          accent={palettes.female.accent}
          label="نساء"
          onPress={() => props.onGender("female")}
          styles={styles}
        />
      </View>
      {props.error ? <Text accessibilityRole="alert" style={styles.error}>{props.error}</Text> : null}
      {props.canRetryRestore ? (
        <Pressable
          accessibilityRole="button"
          onPress={props.onRetryRestore}
          style={styles.retryButton}
        >
          <Text style={[styles.backText, { color: palette.accent }]}>إعادة الاتصال بحسابي</Text>
        </Pressable>
      ) : null}
      <ActionButton
        disabled={props.isSubmitting}
        label={props.isSubmitting ? "جارٍ إنشاء الحساب…" : "إنشاء حساب"}
        onPress={props.onRegister}
        palette={palette}
        styles={styles}
      />
      <Text style={styles.footnote}>لا نطلب بريدك الإلكتروني أو رقم هاتفك في هذه المرحلة.</Text>
    </ScrollView>
  );
}

function GenderChoice(props: {
  active: boolean;
  accent: string;
  label: string;
  onPress: () => void;
  styles: ReturnType<typeof makeStyles>;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected: props.active }}
      onPress={props.onPress}
      style={[
        props.styles.genderChoice,
        { borderColor: props.active ? props.accent : "#DCE2E7" },
        props.active ? { backgroundColor: `${props.accent}12` } : null,
      ]}
    >
      <View style={[props.styles.genderDot, { backgroundColor: props.accent }]} />
      <Text style={[props.styles.genderText, props.active ? { color: props.accent } : null]}>
        {props.label}
      </Text>
    </Pressable>
  );
}

function RoomsScreen(props: {
  error: string;
  filter: RoomType | "all";
  isLoading: boolean;
  isRefreshing: boolean;
  joiningRoomId: string;
  onCreate: () => void;
  onJoinRoom: (room: Room) => void;
  onLogout: () => void;
  onRefresh: () => void;
  onTab: (tab: "live" | "upcoming") => void;
  onType: (type: RoomType | "all") => void;
  palette: Palette;
  rooms: Room[];
  session: Session;
  styles: ReturnType<typeof makeStyles>;
  tab: "live" | "upcoming";
}) {
  const { palette, styles } = props;
  return (
    <>
      <View style={styles.topBar}>
        <View>
          <Text style={styles.brandSmall}>حَلْقَة</Text>
          <Text style={styles.greeting}>السلام عليكم، {props.session.user.username}</Text>
        </View>
        <Pressable accessibilityRole="button" onPress={props.onLogout} style={styles.logoutButton}>
          <Text style={styles.logoutText}>خروج</Text>
        </Pressable>
      </View>
      <View style={styles.pageTitle}>
        <Text style={styles.heading}>المجالس</Text>
        <Text style={styles.body}>مجالس تناسب وقتك واهتماماتك</Text>
      </View>
      <View style={styles.tabs}>
        <TabButton
          active={props.tab === "upcoming"}
          label="قادمة"
          onPress={() => props.onTab("upcoming")}
          styles={styles}
        />
        <TabButton
          active={props.tab === "live"}
          label="مباشرة"
          onPress={() => props.onTab("live")}
          styles={styles}
        />
      </View>
      <ScrollView
        contentContainerStyle={styles.roomsContent}
        refreshControl={
          <RefreshControl
            colors={[palette.accent]}
            onRefresh={props.onRefresh}
            refreshing={props.isRefreshing}
            tintColor={palette.accent}
          />
        }
      >
        <ScrollView
          horizontal
          contentContainerStyle={styles.filters}
          showsHorizontalScrollIndicator={false}
        >
          {types.map((type) => (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: props.filter === type }}
              key={type}
              onPress={() => props.onType(type)}
              style={[
                styles.filterChip,
                props.filter === type ? styles.filterChipActive : null,
              ]}
            >
              <Text style={[
                styles.filterText,
                props.filter === type ? styles.filterTextActive : null,
              ]}>
                {typeNames[type]}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
        {props.error ? <Text accessibilityRole="alert" style={styles.error}>{props.error}</Text> : null}
        {props.isLoading ? (
          <ActivityIndicator color={palette.accent} style={styles.loader} size="large" />
        ) : props.rooms.length ? (
          props.rooms.map((room) => (
            <RoomCard
              isJoining={props.joiningRoomId === room.id}
              key={room.id}
              onJoin={() => props.onJoinRoom(room)}
              palette={palette}
              room={room}
              styles={styles}
            />
          ))
        ) : props.error ? null : (
          <View style={styles.emptyState}>
            <Text style={styles.emptyGlyph}>۞</Text>
            <Text style={styles.emptyTitle}>لا توجد مجالس هنا بعد</Text>
            <Text style={styles.body}>أنشئ مجلساً وادعُ الآخرين للانضمام</Text>
          </View>
        )}
      </ScrollView>
      <Pressable
        accessibilityRole="button"
        onPress={props.onCreate}
        style={[styles.fab, { backgroundColor: palette.accent }]}
      >
        <Text style={styles.fabText}>＋  مجلس جديد</Text>
      </Pressable>
    </>
  );
}

function RoomCard(props: {
  isJoining: boolean;
  onJoin: () => void;
  palette: Palette;
  room: Room;
  styles: ReturnType<typeof makeStyles>;
}) {
  const { room, palette, styles } = props;
  const canJoin = room.status === "live";
  const time = room.startsAt
    ? new Date(room.startsAt).toLocaleString("ar", { dateStyle: "medium", timeStyle: "short" })
    : "بدأ الآن";
  return (
    <View style={styles.roomCard}>
      <View style={styles.roomCardTop}>
        <Text style={styles.roomType}>{typeNames[room.type]}</Text>
        <View style={[
          styles.statusPill,
          room.status === "live" ? styles.livePill : null,
        ]}>
          <Text style={[
            styles.statusText,
            room.status === "live" ? styles.liveText : null,
          ]}>
            {room.status === "live" ? "مباشر الآن" : "موعد قادم"}
          </Text>
        </View>
      </View>
      <Text style={styles.roomTitle}>{room.title}</Text>
      {room.description ? <Text style={styles.roomDescription}>{room.description}</Text> : null}
      <View style={styles.roomFooter}>
        <Text style={styles.roomMeta}>{time}</Text>
        <Text style={[styles.roomMeta, { color: palette.accent }]}>
          {room.participantCount}/{room.maxParticipants} مشارك
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        disabled={!canJoin || props.isJoining}
        onPress={props.onJoin}
        style={[
          styles.roomJoinButton,
          { backgroundColor: canJoin ? palette.accent : palette.border },
        ]}
      >
        {props.isJoining
          ? <ActivityIndicator color="#FFFFFF" />
          : <Text style={styles.roomJoinText}>
              {canJoin ? "انضم إلى المجلس" : "سيُتاح عند بدء المجلس"}
            </Text>}
      </Pressable>
    </View>
  );
}

function CreateRoomScreen(props: {
  error: string;
  isSubmitting: boolean;
  onBack: () => void;
  onCreate: () => void;
  onType: (type: RoomType) => void;
  palette: Palette;
  roomDescription: string;
  roomTitle: string;
  setRoomDescription: (value: string) => void;
  setRoomTitle: (value: string) => void;
  roomType: RoomType;
  styles: ReturnType<typeof makeStyles>;
}) {
  const { palette, styles } = props;
  return (
    <ScrollView contentContainerStyle={styles.createContent} keyboardShouldPersistTaps="handled">
      <Pressable accessibilityRole="button" onPress={props.onBack} style={styles.backButton}>
        <Text style={[styles.backText, { color: palette.accent }]}>→  رجوع للمجالس</Text>
      </Pressable>
      <Text style={styles.heading}>إنشاء مجلس</Text>
      <Text style={styles.body}>اختر موضوعاً يجمعكم على الخير</Text>
      <Text style={styles.label}>عنوان المجلس</Text>
      <TextInput
        maxLength={100}
        onChangeText={props.setRoomTitle}
        placeholder="مثال: مراجعة سورة البقرة"
        placeholderTextColor={palette.muted}
        style={styles.input}
        value={props.roomTitle}
      />
      <Text style={styles.label}>وصف مختصر (اختياري)</Text>
      <TextInput
        maxLength={500}
        multiline
        onChangeText={props.setRoomDescription}
        placeholder="ما الذي سنقرأه أو نتدرب عليه؟"
        placeholderTextColor={palette.muted}
        style={[styles.input, styles.multiline]}
        value={props.roomDescription}
      />
      <Text style={styles.label}>نوع المجلس</Text>
      <View style={styles.typeGrid}>
        {types.filter((type): type is RoomType => type !== "all").map((type) => (
          <Pressable
            accessibilityRole="radio"
            accessibilityState={{ selected: props.roomType === type }}
            key={type}
            onPress={() => props.onType(type)}
            style={[
              styles.typeOption,
              props.roomType === type ? styles.typeOptionActive : null,
            ]}
          >
            <Text style={[
              styles.typeOptionText,
              props.roomType === type ? { color: palette.accent } : null,
            ]}>
              {typeNames[type]}
            </Text>
          </Pressable>
        ))}
      </View>
      <View style={styles.instantNote}>
        <Text style={styles.instantTitle}>بدء فوري</Text>
        <Text style={styles.instantText}>سيظهر المجلس للمشاركين الآن. جدولة المواعيد قادمة في مرحلة لاحقة.</Text>
      </View>
      {props.error ? <Text accessibilityRole="alert" style={styles.error}>{props.error}</Text> : null}
      <ActionButton
        disabled={props.isSubmitting}
        label={props.isSubmitting ? "جارٍ إنشاء المجلس…" : "إنشاء المجلس"}
        onPress={props.onCreate}
        palette={palette}
        styles={styles}
      />
    </ScrollView>
  );
}

function TabButton(props: {
  active: boolean;
  label: string;
  onPress: () => void;
  styles: ReturnType<typeof makeStyles>;
}) {
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected: props.active }}
      onPress={props.onPress}
      style={[props.styles.tab, props.active ? props.styles.tabActive : null]}
    >
      <Text style={[props.styles.tabText, props.active ? props.styles.tabTextActive : null]}>
        {props.label}
      </Text>
    </Pressable>
  );
}

function ActionButton(props: {
  disabled: boolean;
  label: string;
  onPress: () => void;
  palette: Palette;
  styles: ReturnType<typeof makeStyles>;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={props.disabled}
      onPress={props.onPress}
      style={[
        props.styles.primaryButton,
        { backgroundColor: props.palette.accent },
        props.disabled ? props.styles.disabledButton : null,
      ]}
    >
      {props.disabled
        ? <ActivityIndicator color="#FFFFFF" />
        : <Text style={props.styles.primaryButtonText}>{props.label}</Text>}
    </Pressable>
  );
}

function makeStyles(palette: Palette) {
  return StyleSheet.create({
    app: { flex: 1 },
    centered: { alignItems: "center", flex: 1, justifyContent: "center" },
    authContent: { flexGrow: 1, justifyContent: "center", padding: 24, paddingBottom: 40 },
    brandMark: {
      alignItems: "center",
      alignSelf: "center",
      backgroundColor: palette.tint,
      borderRadius: 28,
      height: 56,
      justifyContent: "center",
      marginBottom: 8,
      width: 56,
    },
    brandGlyph: { color: palette.accent, fontSize: 28, fontWeight: "700" },
    brand: { color: palette.accent, fontSize: 30, fontWeight: "800", textAlign: "center", writingDirection: "rtl" },
    brandSmall: { color: palette.accent, fontSize: 21, fontWeight: "800", writingDirection: "rtl" },
    subtitle: { color: palette.muted, fontSize: 14, marginBottom: 32, textAlign: "center", writingDirection: "rtl" },
    heading: { color: palette.text, fontSize: 26, fontWeight: "700", marginBottom: 6, textAlign: "right", writingDirection: "rtl" },
    body: { color: palette.muted, fontSize: 15, lineHeight: 24, textAlign: "right", writingDirection: "rtl" },
    label: { color: palette.text, fontSize: 15, fontWeight: "600", marginBottom: 9, marginTop: 22, textAlign: "right", writingDirection: "rtl" },
    input: {
      backgroundColor: palette.surface,
      borderColor: palette.border,
      borderRadius: 14,
      borderWidth: 1,
      color: palette.text,
      fontSize: 16,
      minHeight: 54,
      paddingHorizontal: 16,
      textAlign: "right",
      writingDirection: "rtl",
    },
    multiline: { minHeight: 104, paddingTop: 14, textAlignVertical: "top" },
    genderRow: { flexDirection: "row", gap: 12, marginTop: 2 },
    genderChoice: {
      alignItems: "center",
      borderRadius: 14,
      borderWidth: 1.5,
      flex: 1,
      flexDirection: "row",
      gap: 10,
      minHeight: 56,
      paddingHorizontal: 16,
    },
    genderDot: { borderRadius: 6, height: 12, width: 12 },
    genderText: { color: palette.text, fontSize: 16, fontWeight: "600", writingDirection: "rtl" },
    error: { color: "#B42318", fontSize: 14, lineHeight: 21, marginTop: 14, textAlign: "right", writingDirection: "rtl" },
    primaryButton: { alignItems: "center", borderRadius: 14, justifyContent: "center", marginTop: 22, minHeight: 54, paddingHorizontal: 16 },
    primaryButtonText: { color: "#FFFFFF", fontSize: 16, fontWeight: "700", writingDirection: "rtl" },
    disabledButton: { opacity: 0.65 },
    footnote: { color: palette.muted, fontSize: 12, lineHeight: 19, marginTop: 18, textAlign: "center", writingDirection: "rtl" },
    topBar: { alignItems: "center", flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 20, paddingTop: 16 },
    greeting: { color: palette.muted, fontSize: 13, marginTop: 2, textAlign: "right", writingDirection: "rtl" },
    logoutButton: { minHeight: 44, justifyContent: "center", paddingHorizontal: 12 },
    logoutText: { color: palette.muted, fontSize: 14, writingDirection: "rtl" },
    pageTitle: { paddingHorizontal: 20, paddingTop: 22 },
    tabs: { backgroundColor: palette.tint, borderRadius: 13, flexDirection: "row", marginHorizontal: 20, marginTop: 18, padding: 4 },
    tab: { alignItems: "center", borderRadius: 10, flex: 1, justifyContent: "center", minHeight: 44 },
    tabActive: { backgroundColor: palette.surface },
    tabText: { color: palette.muted, fontSize: 15, fontWeight: "600", writingDirection: "rtl" },
    tabTextActive: { color: palette.accent },
    roomsContent: { paddingBottom: 110, paddingHorizontal: 20, paddingTop: 16 },
    filters: { flexDirection: "row", gap: 8, paddingBottom: 16, paddingTop: 2 },
    filterChip: { backgroundColor: palette.surface, borderColor: palette.border, borderRadius: 20, borderWidth: 1, justifyContent: "center", minHeight: 38, paddingHorizontal: 15 },
    filterChipActive: { backgroundColor: palette.accent, borderColor: palette.accent },
    filterText: { color: palette.muted, fontSize: 13, writingDirection: "rtl" },
    filterTextActive: { color: "#FFFFFF", fontWeight: "600" },
    roomCard: { backgroundColor: palette.surface, borderColor: palette.border, borderRadius: 16, borderWidth: 1, marginBottom: 12, padding: 16 },
    roomCardTop: { alignItems: "center", flexDirection: "row", justifyContent: "space-between" },
    roomType: { color: palette.accent, fontSize: 13, fontWeight: "700", writingDirection: "rtl" },
    statusPill: { backgroundColor: palette.tint, borderRadius: 20, paddingHorizontal: 10, paddingVertical: 5 },
    livePill: { backgroundColor: "#E7F5ED" },
    statusText: { color: palette.accent, fontSize: 12, writingDirection: "rtl" },
    liveText: { color: "#267044" },
    roomTitle: { color: palette.text, fontSize: 18, fontWeight: "700", marginTop: 15, textAlign: "right", writingDirection: "rtl" },
    roomDescription: { color: palette.muted, fontSize: 14, lineHeight: 22, marginTop: 7, textAlign: "right", writingDirection: "rtl" },
    roomFooter: { borderTopColor: palette.border, borderTopWidth: 1, flexDirection: "row", justifyContent: "space-between", marginTop: 14, paddingTop: 12 },
    roomMeta: { color: palette.muted, fontSize: 12, writingDirection: "rtl" },
    roomJoinButton: { alignItems: "center", borderRadius: 12, justifyContent: "center", marginTop: 14, minHeight: 46 },
    roomJoinText: { color: "#FFFFFF", fontSize: 15, fontWeight: "700", writingDirection: "rtl" },
    emptyState: { alignItems: "center", paddingHorizontal: 12, paddingTop: 60 },
    emptyGlyph: { color: palette.accent, fontSize: 42, marginBottom: 12 },
    emptyTitle: { color: palette.text, fontSize: 17, fontWeight: "700", marginBottom: 6, textAlign: "center", writingDirection: "rtl" },
    loader: { marginTop: 48 },
    fab: { alignItems: "center", alignSelf: "center", borderRadius: 28, bottom: 20, elevation: 3, justifyContent: "center", minHeight: 54, paddingHorizontal: 24, position: "absolute" },
    fabText: { color: "#FFFFFF", fontSize: 16, fontWeight: "700", writingDirection: "rtl" },
    createContent: { padding: 20, paddingBottom: 40 },
    backButton: { alignSelf: "flex-start", justifyContent: "center", minHeight: 48, paddingHorizontal: 4 },
    retryButton: { alignItems: "center", justifyContent: "center", marginTop: 16, minHeight: 48 },
    backText: { fontSize: 15, fontWeight: "600", writingDirection: "rtl" },
    typeGrid: { flexDirection: "row", flexWrap: "wrap", gap: 9 },
    typeOption: { alignItems: "center", backgroundColor: palette.surface, borderColor: palette.border, borderRadius: 12, borderWidth: 1, justifyContent: "center", minHeight: 48, minWidth: "30%", paddingHorizontal: 13 },
    typeOptionActive: { backgroundColor: palette.tint, borderColor: palette.accent, borderWidth: 1.5 },
    typeOptionText: { color: palette.text, fontSize: 14, writingDirection: "rtl" },
    instantNote: { backgroundColor: palette.tint, borderRadius: 14, marginTop: 22, padding: 14 },
    instantTitle: { color: palette.text, fontSize: 15, fontWeight: "700", textAlign: "right", writingDirection: "rtl" },
    instantText: { color: palette.muted, fontSize: 13, lineHeight: 21, marginTop: 5, textAlign: "right", writingDirection: "rtl" },
  });
}
