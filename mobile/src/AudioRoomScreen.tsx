import {
  AndroidAudioTypePresets,
  AudioSession,
  LiveKitRoom,
  useConnectionState,
  useLocalParticipant,
  useParticipants,
} from "@livekit/react-native";
import React, { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { AudioPresets } from "livekit-client";
import { ApiError } from "./api";
import type { Palette } from "./theme";
import type {
  AudioRoomParticipant,
  AudioRoomSession,
  AudioRoomState,
} from "./types";

type Props = {
  audioRoom: AudioRoomSession;
  onExit: (endRoom: boolean) => Promise<void>;
  onKick: (userId: string) => Promise<void>;
  onMuteAll: (muted: boolean) => Promise<AudioRoomState>;
  onPassMic: (userId: string) => Promise<AudioRoomState>;
  onRaiseHand: (raised: boolean) => Promise<void>;
  onSetCohost: (userId: string, cohost: boolean) => Promise<void>;
  palette: Palette;
};

type ParticipantMetadata = {
  role?: AudioRoomParticipant["role"];
  mic_active?: boolean;
  muted_all?: boolean;
  hand_raised_at?: string | null;
};

function readMetadata(metadata: string | undefined): ParticipantMetadata {
  if (!metadata) return {};
  try {
    return JSON.parse(metadata) as ParticipantMetadata;
  } catch {
    return {};
  }
}

function roleLabel(role: ParticipantMetadata["role"], micActive: boolean): string {
  if (role === "host") return micActive ? "المضيف والقارئ" : "المضيف";
  if (role === "cohost") return micActive ? "المشرف والقارئ" : "المشرف";
  if (role === "reader" || micActive) return "القارئ";
  return "مستمع";
}

function errorText(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return "تعذر تنفيذ الطلب. حاول مجدداً.";
}

export default function AudioRoomScreen(props: Props) {
  const [audioReady, setAudioReady] = useState(false);
  const [audioError, setAudioError] = useState("");

  useEffect(() => {
    let active = true;
    const start = async () => {
      await AudioSession.configureAudio({
        android: {
          preferredOutputList: ["bluetooth", "headset", "speaker", "earpiece"],
          audioTypeOptions: AndroidAudioTypePresets.communication,
        },
        ios: { defaultOutput: "speaker" },
      });
      await AudioSession.startAudioSession();
      if (active) setAudioReady(true);
    };
    void start().catch((error: unknown) => {
      if (active) setAudioError(errorText(error));
    });
    return () => {
      active = false;
      void AudioSession.stopAudioSession().catch((error: unknown) => {
        console.warn("Unable to stop LiveKit audio session", error);
      });
    };
  }, []);

  const roomOptions = useMemo(() => ({
    adaptiveStream: false,
    dynacast: false,
    publishDefaults: {
      audioPreset: AudioPresets.speech,
      dtx: true,
      red: true,
      forceStereo: false,
      simulcast: false,
    },
  }), []);
  const localStyles = useMemo(() => makeRoomStyles(props.palette), [props.palette]);

  return (
    <View style={[localStyles.container, { backgroundColor: props.palette.background }]}>
      {!audioReady ? (
        <View style={localStyles.centered}>
          {audioError
            ? <Text accessibilityRole="alert" style={localStyles.error}>{audioError}</Text>
            : <ActivityIndicator color={props.palette.accent} size="large" />}
        </View>
      ) : (
        <LiveKitRoom
          audio={false}
          connect
          onError={(error) => setAudioError(error.message)}
          onMediaDeviceFailure={() => setAudioError("تعذر الوصول إلى الميكروفون. تحقق من الإذن وحاول مجدداً.")}
          options={roomOptions}
          serverUrl={props.audioRoom.livekit_url}
          token={props.audioRoom.token}
          video={false}
        >
          <RoomControls
            audioRoom={props.audioRoom}
            localStyles={localStyles}
            onExit={props.onExit}
            onKick={props.onKick}
            onMuteAll={props.onMuteAll}
            onPassMic={props.onPassMic}
            onRaiseHand={props.onRaiseHand}
            onSetCohost={props.onSetCohost}
            palette={props.palette}
            roomError={audioError}
          />
        </LiveKitRoom>
      )}
    </View>
  );
}

function RoomControls(props: {
  audioRoom: AudioRoomSession;
  localStyles: ReturnType<typeof makeRoomStyles>;
  onExit: Props["onExit"];
  onKick: Props["onKick"];
  onMuteAll: Props["onMuteAll"];
  onPassMic: Props["onPassMic"];
  onRaiseHand: Props["onRaiseHand"];
  onSetCohost: Props["onSetCohost"];
  palette: Palette;
  roomError: string;
}) {
  const { localParticipant, isMicrophoneEnabled } = useLocalParticipant();
  const participants = useParticipants();
  const connectionState = useConnectionState();
  const [actionError, setActionError] = useState("");
  const [recitationMode, setRecitationMode] = useState(true);
  const [handledMicGrant, setHandledMicGrant] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const localMetadata = readMetadata(localParticipant.metadata);
  const canSpeak = Boolean(localMetadata.mic_active && !localMetadata.muted_all);
  const isHost = localMetadata.role === "host";
  const isModerator = isHost || localMetadata.role === "cohost";
  const isHandRaised = Boolean(localMetadata.hand_raised_at);
  const isMutedAll = Boolean(localMetadata.muted_all);
  const connection = String(connectionState).toLowerCase();
  const quality = String(localParticipant.connectionQuality).toLowerCase();
  const currentReader = participants.find(
    (participant) => readMetadata(participant.metadata).mic_active,
  );
  const queuedHands = participants
    .map((participant) => ({
      participant,
      metadata: readMetadata(participant.metadata),
    }))
    .filter(({ metadata }) => Boolean(metadata.hand_raised_at))
    .sort((a, b) =>
      Date.parse(a.metadata.hand_raised_at ?? "") -
      Date.parse(b.metadata.hand_raised_at ?? ""),
    );
  const participantList = participants.map((participant) => ({
    participant,
    metadata: readMetadata(participant.metadata),
  }));
  const styles = props.localStyles;

  const setMicrophone = async (enabled: boolean, gentle = recitationMode) => {
    await localParticipant.setMicrophoneEnabled(
      enabled,
      {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: !gentle,
        autoGainControl: !gentle,
      },
      {
        audioPreset: AudioPresets.speech,
        dtx: true,
        red: true,
        forceStereo: false,
        simulcast: false,
      },
    );
  };

  useEffect(() => {
    if (!canSpeak) {
      setHandledMicGrant(false);
      if (isMicrophoneEnabled) {
        void localParticipant.setMicrophoneEnabled(false).catch((error: unknown) => {
          setActionError(errorText(error));
        });
      }
      return;
    }
    if (!handledMicGrant) {
      setHandledMicGrant(true);
      void setMicrophone(true).then(() => setActionError("")).catch((error: unknown) => {
        setActionError(`تعذر تشغيل الميكروفون: ${errorText(error)}`);
      });
    }
  }, [canSpeak, handledMicGrant, isMicrophoneEnabled, localParticipant]);

  const runAction = async (action: () => Promise<unknown>) => {
    setIsBusy(true);
    setActionError("");
    try {
      await action();
    } catch (error) {
      setActionError(errorText(error));
    } finally {
      setIsBusy(false);
    }
  };

  const qualityLabel =
    quality === "excellent" ? "ممتاز" :
    quality === "good" ? "جيد" :
    quality === "poor" || quality === "lost" ? "ضعيف" : "جارٍ القياس";
  const connectionLabel =
    connection === "connected" ? "متصل" :
    connection === "reconnecting" ? "يعيد الاتصال" :
    connection === "connecting" ? "جارٍ الاتصال" : "غير متصل";
  const connectionColor =
    connection === "connected" && quality !== "poor" && quality !== "lost"
      ? "#267044"
      : "#A15C00";

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <View style={styles.header}>
        <View style={styles.headerText}>
          <Text style={styles.brand}>حَلْقَة</Text>
          <Text style={styles.roomTitle}>{props.audioRoom.state.title}</Text>
        </View>
        <View style={[styles.connectionPill, { borderColor: connectionColor }]}>
          <View style={[styles.connectionDot, { backgroundColor: connectionColor }]} />
          <Text style={[styles.connectionText, { color: connectionColor }]}>
            {connectionLabel} · {qualityLabel}
          </Text>
        </View>
      </View>

      <View style={styles.nowCard}>
        <Text style={styles.nowLabel}>القارئ الآن</Text>
        <Text style={styles.nowName}>
          {currentReader?.name ?? "لم يُمرّر الميكروفون بعد"}
        </Text>
        {isMutedAll ? <Text style={styles.mutedNote}>الميكروفونات مكتومة من المضيف</Text> : null}
      </View>

      <Text style={styles.sectionTitle}>المشاركون ({participants.length})</Text>
      {participantList.map(({ participant, metadata }) => {
        const self = participant.identity === localParticipant.identity;
        const queued = Boolean(metadata.hand_raised_at);
        const participantIsModerator =
          metadata.role === "host" || metadata.role === "cohost";
        const canKick = isModerator && !self &&
          metadata.role !== "host" &&
          (isHost || metadata.role !== "cohost");
        return (
          <View key={participant.identity} style={styles.participantRow}>
            <View style={styles.participantInfo}>
              <Text style={styles.participantName}>
                {participant.name || participant.identity}
                {self ? " (أنت)" : ""}
              </Text>
              <Text style={styles.participantRole}>
                {roleLabel(metadata.role, Boolean(metadata.mic_active))}
                {participantIsModerator && queued ? " · رفع يده" : queued ? " · رفع يده" : ""}
                {participant.isSpeaking ? " · يتلو الآن" : ""}
              </Text>
            </View>
            {isModerator && queued ? (
              <SmallButton
                  disabled={isBusy}
                label="مرّر الميكروفون"
                onPress={() => void runAction(() => props.onPassMic(participant.identity))}
                palette={props.palette}
              />
            ) : null}
            {isHost && !self && metadata.role !== "host" ? (
              <SmallButton
                disabled={isBusy}
                label={metadata.role === "cohost" ? "إلغاء الإشراف" : "مشرف"}
                onPress={() => void runAction(() =>
                  props.onSetCohost(participant.identity, metadata.role !== "cohost"),
                )}
                palette={props.palette}
              />
            ) : null}
            {canKick ? (
              <SmallButton
                disabled={isBusy}
                label="إخراج"
                onPress={() => void runAction(() => props.onKick(participant.identity))}
                palette={props.palette}
              />
            ) : null}
          </View>
        );
      })}

      {isModerator && queuedHands.length > 0 ? (
        <View style={styles.queueBox}>
          <Text style={styles.sectionTitle}>طابور القراءة</Text>
          {queuedHands.map(({ participant }, index) => (
            <Text key={participant.identity} style={styles.queueText}>
              {index + 1}. {participant.name || participant.identity}
            </Text>
          ))}
        </View>
      ) : null}

      {props.roomError ? (
        <Text accessibilityRole="alert" style={styles.error}>{props.roomError}</Text>
      ) : null}
      {actionError ? <Text accessibilityRole="alert" style={styles.error}>{actionError}</Text> : null}

      {canSpeak ? (
        <View style={styles.controlGroup}>
          <PrimaryButton
            disabled={isBusy}
            label={isMicrophoneEnabled ? "كتم ميكروفوني" : "تشغيل ميكروفوني"}
            onPress={() => void runAction(() => setMicrophone(!isMicrophoneEnabled))}
            palette={props.palette}
          />
          <SecondaryButton
            disabled={isBusy}
            label={recitationMode ? "وضع التلاوة: لطيف" : "وضع المعالجة: عادي"}
            onPress={() => {
              const next = !recitationMode;
              setRecitationMode(next);
              if (isMicrophoneEnabled) {
                void runAction(async () => {
                  await localParticipant.setMicrophoneEnabled(false);
                  await setMicrophone(true, next);
                });
              }
            }}
            palette={props.palette}
          />
        </View>
      ) : !isModerator ? (
        <PrimaryButton
          disabled={isBusy}
          label={isHandRaised ? "إلغاء رفع اليد" : "ارفع يدك لطلب القراءة"}
          onPress={() => void runAction(() => props.onRaiseHand(!isHandRaised))}
          palette={props.palette}
        />
      ) : null}

      {isModerator ? (
        <View style={styles.controlGroup}>
          <PrimaryButton
            disabled={isBusy}
            label="تسلّم الميكروفون"
            onPress={() => void runAction(() => props.onPassMic(localParticipant.identity))}
            palette={props.palette}
          />
          <SecondaryButton
            disabled={isBusy}
            label={isMutedAll ? "إلغاء كتم الجميع" : "كتم الجميع"}
            onPress={() => void runAction(() => props.onMuteAll(!isMutedAll))}
            palette={props.palette}
          />
        </View>
      ) : null}

      <Pressable
        accessibilityRole="button"
        disabled={isBusy}
        onPress={() => void runAction(() => props.onExit(isHost))}
        style={[styles.leaveButton, isHost ? styles.endButton : null]}
      >
        <Text style={styles.leaveText}>
          {isHost ? "إنهاء المجلس للجميع" : "مغادرة المجلس"}
        </Text>
      </Pressable>

      <Text style={styles.privacyNote}>
        المجلس صوتي فقط. لا تشارك معلومات شخصية حساسة.
      </Text>
    </ScrollView>
  );
}

function PrimaryButton(props: {
  disabled?: boolean;
  label: string;
  onPress: () => void;
  palette: Palette;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={props.disabled}
      onPress={props.onPress}
      style={[
        styles.primary,
        { backgroundColor: props.palette.accent },
        props.disabled ? styles.disabled : null,
      ]}
    >
      <Text style={styles.primaryText}>{props.label}</Text>
    </Pressable>
  );
}

function SecondaryButton(props: {
  disabled?: boolean;
  label: string;
  onPress: () => void;
  palette: Palette;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={props.disabled}
      onPress={props.onPress}
      style={[
        styles.secondary,
        { borderColor: props.palette.border },
        props.disabled ? styles.disabled : null,
      ]}
    >
      <Text style={[styles.secondaryText, { color: props.palette.accent }]}>
        {props.label}
      </Text>
    </Pressable>
  );
}

function SmallButton(props: {
  disabled?: boolean;
  label: string;
  onPress: () => void;
  palette: Palette;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={props.disabled}
      onPress={props.onPress}
      style={[
        styles.smallButton,
        { backgroundColor: props.palette.tint },
        props.disabled ? styles.disabled : null,
      ]}
    >
      <Text style={[styles.smallButtonText, { color: props.palette.accent }]}>
        {props.label}
      </Text>
    </Pressable>
  );
}

function makeRoomStyles(palette: Palette) {
  return StyleSheet.create({
    container: { flex: 1 },
    centered: { alignItems: "center", flex: 1, justifyContent: "center", padding: 24 },
    content: { padding: 20, paddingBottom: 36 },
    header: { alignItems: "center", flexDirection: "row", justifyContent: "space-between", marginBottom: 22 },
    headerText: { flex: 1 },
    brand: { color: palette.accent, fontSize: 20, fontWeight: "800", textAlign: "right", writingDirection: "rtl" },
    roomTitle: { color: palette.text, fontSize: 18, fontWeight: "700", marginTop: 4, textAlign: "right", writingDirection: "rtl" },
    connectionPill: { alignItems: "center", borderRadius: 16, borderWidth: 1, flexDirection: "row", gap: 6, marginStart: 10, paddingHorizontal: 10, paddingVertical: 8 },
    connectionDot: { borderRadius: 5, height: 9, width: 9 },
    connectionText: { fontSize: 11, writingDirection: "rtl" },
    nowCard: { alignItems: "center", backgroundColor: palette.surface, borderColor: palette.border, borderRadius: 20, borderWidth: 1, marginBottom: 24, padding: 24 },
    nowLabel: { color: palette.muted, fontSize: 14, writingDirection: "rtl" },
    nowName: { color: palette.text, fontSize: 22, fontWeight: "700", marginTop: 10, textAlign: "center", writingDirection: "rtl" },
    mutedNote: { color: "#A15C00", fontSize: 13, marginTop: 8, writingDirection: "rtl" },
    sectionTitle: { color: palette.text, fontSize: 17, fontWeight: "700", marginBottom: 12, textAlign: "right", writingDirection: "rtl" },
    participantRow: { alignItems: "center", backgroundColor: palette.surface, borderColor: palette.border, borderRadius: 14, borderWidth: 1, flexDirection: "row", gap: 8, marginBottom: 9, minHeight: 62, paddingHorizontal: 12, paddingVertical: 8 },
    participantInfo: { flex: 1 },
    participantName: { color: palette.text, fontSize: 15, fontWeight: "600", textAlign: "right", writingDirection: "rtl" },
    participantRole: { color: palette.muted, fontSize: 12, marginTop: 4, textAlign: "right", writingDirection: "rtl" },
    queueBox: { backgroundColor: palette.tint, borderRadius: 14, marginTop: 12, padding: 15 },
    queueText: { color: palette.text, fontSize: 14, lineHeight: 24, textAlign: "right", writingDirection: "rtl" },
    controlGroup: { gap: 10, marginTop: 12 },
    primary: { alignItems: "center", borderRadius: 14, justifyContent: "center", marginTop: 14, minHeight: 52, paddingHorizontal: 16 },
    primaryText: { color: "#FFFFFF", fontSize: 15, fontWeight: "700", textAlign: "center", writingDirection: "rtl" },
    secondary: { alignItems: "center", backgroundColor: palette.surface, borderRadius: 14, borderWidth: 1, justifyContent: "center", minHeight: 48, paddingHorizontal: 14 },
    secondaryText: { fontSize: 14, fontWeight: "600", textAlign: "center", writingDirection: "rtl" },
    smallButton: { alignItems: "center", borderRadius: 10, justifyContent: "center", minHeight: 40, paddingHorizontal: 9 },
    smallButtonText: { fontSize: 12, fontWeight: "700", textAlign: "center", writingDirection: "rtl" },
    leaveButton: { alignItems: "center", backgroundColor: "#E9EEF2", borderRadius: 14, justifyContent: "center", marginTop: 24, minHeight: 52 },
    endButton: { backgroundColor: "#FDE8E7" },
    leaveText: { color: "#A42318", fontSize: 15, fontWeight: "700", writingDirection: "rtl" },
    error: { color: "#B42318", fontSize: 13, lineHeight: 20, marginTop: 12, textAlign: "right", writingDirection: "rtl" },
    privacyNote: { color: palette.muted, fontSize: 12, lineHeight: 19, marginTop: 16, textAlign: "center", writingDirection: "rtl" },
  });
}

const styles = StyleSheet.create({
  disabled: { opacity: 0.55 },
  primary: { alignItems: "center", borderRadius: 14, justifyContent: "center", marginTop: 14, minHeight: 52, paddingHorizontal: 16 },
  primaryText: { color: "#FFFFFF", fontSize: 15, fontWeight: "700", textAlign: "center", writingDirection: "rtl" },
  secondary: { alignItems: "center", backgroundColor: "#FFFFFF", borderRadius: 14, borderWidth: 1, justifyContent: "center", minHeight: 48, paddingHorizontal: 14 },
  secondaryText: { fontSize: 14, fontWeight: "600", textAlign: "center", writingDirection: "rtl" },
  smallButton: { alignItems: "center", borderRadius: 10, justifyContent: "center", minHeight: 40, paddingHorizontal: 9 },
  smallButtonText: { fontSize: 12, fontWeight: "700", textAlign: "center", writingDirection: "rtl" },
});
