import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Platform,
  KeyboardAvoidingView,
  Image,
  TextInput,
  Linking,
  useColorScheme,
  Appearance,
  Animated,
  Easing,
} from 'react-native';
import { SafeAreaProvider, initialWindowMetrics, useSafeAreaInsets } from 'react-native-safe-area-context';

/**
 * Renders children inside a View that respects the device safe area.
 * Lives inside our Modal's own SafeAreaProvider so it works even when the
 * host app does not wrap its tree in a SafeAreaProvider.
 */
const SafePanelView = ({
  backgroundColor,
  children,
}: {
  backgroundColor: string;
  children: React.ReactNode;
}) => {
  const insets = useSafeAreaInsets();
  return (
    <View
      style={{
        flex: 1,
        backgroundColor,
        paddingTop: insets.top,
        paddingBottom: insets.bottom,
      }}
    >
      {children}
    </View>
  );
};
import { CloudTrain, StreamReveal, lacksContact, LACKS_CONTACT_MESSAGE, defaultPhoneCountry, type Agent, type SubmitLeadResult } from '@cloudtrain/sdk';

// Try to use expo/fetch (streaming-capable) when available — RN's default fetch
// does not expose `response.body` as a ReadableStream. Falls back gracefully
// for bare React Native or other environments.
let streamingFetch: typeof fetch | undefined;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const m: any = require('expo/fetch');
  const candidate = m?.fetch ?? m?.default?.fetch ?? m?.default ?? m;
  streamingFetch = typeof candidate === 'function' ? (candidate as typeof fetch) : undefined;
} catch {
  streamingFetch = undefined;
}

// Try to use @react-native-async-storage/async-storage for conversation
// persistence. Optional peer dep — if not installed, persistence silently no-ops.
type AsyncStorageLike = {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
};
let asyncStorage: AsyncStorageLike | undefined;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const m: any = require('@react-native-async-storage/async-storage');
  const candidate = m?.default ?? m;
  if (candidate && typeof candidate.getItem === 'function') {
    asyncStorage = candidate as AsyncStorageLike;
  }
} catch {
  asyncStorage = undefined;
}

// Try to use expo-document-picker for the paperclip button. Optional peer
// dep — if not installed, the paperclip is hidden and attachments aren't
// exposed in the UI. Host apps that want file attach must install it.
type DocumentAsset = {
  uri: string;
  name: string;
  size?: number;
  mimeType?: string;
};
type DocumentPickerResult =
  | { canceled: true; assets?: DocumentAsset[] | null }
  | { canceled: false; assets: DocumentAsset[] }
  | { type: 'success'; uri: string; name: string; size?: number; mimeType?: string }
  | { type: 'cancel' };
type DocumentPickerLike = {
  getDocumentAsync: (opts?: {
    type?: string | string[];
    multiple?: boolean;
    copyToCacheDirectory?: boolean;
  }) => Promise<DocumentPickerResult>;
};
let documentPicker: DocumentPickerLike | undefined;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const m: any = require('expo-document-picker');
  const candidate = m?.default ?? m;
  if (candidate && typeof candidate.getDocumentAsync === 'function') {
    documentPicker = candidate as DocumentPickerLike;
  }
} catch {
  documentPicker = undefined;
}

/**
 * RFC 4122 v4 UUID. Uses `crypto.randomUUID` when available (Hermes on
 * RN 0.74+, Node, browsers); falls back to a Math.random-based generator
 * for older runtimes. The server treats the id as opaque — collision
 * risk is negligible (2^122 space) and cross-agent isolation is enforced
 * by a unique constraint on (connection_id, conversation_id).
 */
function generateConversationId(): string {
  const c: { randomUUID?: () => string } | undefined = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (typeof c?.randomUUID === 'function') return c.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    const v = ch === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}
import { ChatHeader } from './components/chat-header';
import { ChatBubble, type Message, type MessageAttachment } from './components/chat-bubble';
import { ChatInput } from './components/chat-input';

const attachmentKindFromMime = (mime: string): MessageAttachment['kind'] => {
  const t = mime.toLowerCase();
  if (t.startsWith('image/')) return 'image';
  if (t.startsWith('audio/')) return 'audio';
  return 'document';
};
import { ChatIcon } from './icons';
import { CountryPicker } from './components/country-picker';
import { darkTheme, lightTheme, mergeTheme, type Theme } from './theme';

/** One input of the pre-chat form, from the agent's lead fields. */
type PreChatField = {
  name: string;
  label: string;
  type: 'default' | 'email-address' | 'phone-pad';
  required: boolean;
};

type CapturedLead = Record<string, string>;

type Attachment = {
  localId: string;
  messageId?: number;
  name: string;
  size: number;
  mimeType: string;
  status: 'uploading' | 'ready' | 'error';
  progress: number;
  error?: string;
  abortController?: AbortController;
};

const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

const ACCEPT_BY_TYPE: Record<string, string[]> = {
  image: ['image/*'],
  audio: ['audio/*'],
  document: [
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/plain',
  ],
};

const acceptFor = (allowedTypes: string[]): string[] =>
  allowedTypes.flatMap((t) => ACCEPT_BY_TYPE[t] ?? []);

const hasAttachableType = (allowedTypes: string[]): boolean =>
  allowedTypes.some((t) => t in ACCEPT_BY_TYPE);

export type CloudtrainChatbotProps = {
  apiKey: string;
  baseUrl?: string;
  chatSuggestions?: string[];
  theme?: 'light' | 'dark' | 'system';
  themeOverride?: Partial<Theme>;
  meta?: Record<string, unknown>;
  hideBranding?: boolean;
  botName?: string;
  avatarUrl?: string;
  welcomeMessage?: string;
  welcomeSubtitle?: string;
  position?: 'bottom-right' | 'bottom-left';
  /** Called when a chat request fails (excluding user-initiated aborts). */
  onError?: (error: unknown) => void;
  /** Called when the chat panel opens. */
  onChatOpened?: () => void;
  /** Called when the chat panel closes. */
  onChatClosed?: () => void;
  /** Called when the user submits a message. */
  onMessageSent?: (event: { text: string }) => void;
  /** Called when a complete AI reply has finished streaming. */
  onMessageReceived?: (event: { text: string }) => void;
  /** Called when the user resets the conversation. */
  onConversationReset?: () => void;
  /**
   * Called when the user submits the pre-chat form, with the values by lead
   * field name. For the app's own analytics; the lead itself is saved by
   * CloudTrain with the first message. The form is set in the CloudTrain
   * dashboard: the widget's "Ask for details before the chat", and the
   * agent's lead fields.
   */
  onLeadCaptured?: (lead: CapturedLead) => void;
  /**
   * Milliseconds between each character reveal in the streaming animation.
   * `0` (default) shows characters as fast as they arrive from the network.
   * A positive value (e.g. `20`) produces a typewriter effect.
   */
  revealDelayMs?: number;
  /**
   * If true, the chat panel opens automatically when the chatbot mounts.
   * Useful for demos, onboarding flows, or pages where engagement is desired.
   */
  defaultOpen?: boolean;
  /**
   * Render the chat in the screen instead of as a floating button and a
   * modal: no button, no close, always open. It fills its parent (flex: 1),
   * and the screen around it owns the safe area.
   */
  inline?: boolean;
  /**
   * Persist the conversation in AsyncStorage so it survives app restarts.
   * Requires `@react-native-async-storage/async-storage` to be installed.
   * Defaults to `true`; silently no-ops if AsyncStorage is not available.
   */
  persistConversation?: boolean;
  /**
   * How long (in hours) to keep a persisted conversation before discarding
   * on next load. Defaults to 7 days. Pass `0` to keep indefinitely.
   */
  persistTtlHours?: number;
  /**
   * Override the AsyncStorage key used to persist the conversation.
   * Defaults to `cloudtrain-chat`.
   */
  persistStorageKey?: string;
};

const DEFAULT_WELCOME = 'How can I help you today?';

export const CloudtrainChatbot = (props: CloudtrainChatbotProps) => {
  const {
    apiKey,
    baseUrl,
    chatSuggestions = [],
    theme: themePref = 'system',
    themeOverride,
    meta = {},
    hideBranding = false,
    botName,
    avatarUrl,
    welcomeMessage = DEFAULT_WELCOME,
    welcomeSubtitle,
    position = 'bottom-right',
    onError,
    onChatOpened,
    onChatClosed,
    onMessageSent,
    onMessageReceived,
    onConversationReset,
    onLeadCaptured,
    revealDelayMs = 0,
    defaultOpen = false,
    inline = false,
    persistConversation = true,
    persistTtlHours = 24 * 7,
    persistStorageKey,
  } = props;

  const storageKey = persistStorageKey ?? 'cloudtrain-chat';
  const persistenceEnabled = persistConversation && !!asyncStorage;

  const hookScheme = useColorScheme();
  const systemScheme = hookScheme ?? Appearance.getColorScheme();
  const activeMode: 'light' | 'dark' =
    themePref === 'system' ? (systemScheme === 'dark' ? 'dark' : 'light') : themePref;

  const theme = useMemo(
    () => mergeTheme(activeMode === 'dark' ? darkTheme : lightTheme, themeOverride),
    [activeMode, themeOverride],
  );

  const client = useMemo(
    () => new CloudTrain({ apiKey, baseUrl, fetch: streamingFetch }),
    [apiKey, baseUrl],
  );

  const [isOpen, setIsOpen] = useState(defaultOpen || inline);
  const [hasOpenedOnce, setHasOpenedOnce] = useState(defaultOpen || inline);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [fetched, setFetched] = useState<Agent | null>(null);
  const [fabAvatarLoaded, setFabAvatarLoaded] = useState(false);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [capturedLead, setCapturedLead] = useState<CapturedLead | null>(null);
  const [preChatValues, setPreChatValues] = useState<CapturedLead>({});
  const [preChatError, setPreChatError] = useState<string | null>(null);
  /** What the server said is wrong with each field, by name. */
  const [preChatFieldErrors, setPreChatFieldErrors] = useState<Record<string, string>>({});
  const [preChatSubmitting, setPreChatSubmitting] = useState(false);
  /** The country beside a phone field; starts at the visitor's once the agent loads. */
  const [phoneCountry, setPhoneCountry] = useState<string | undefined>();
  // Server-side conversation identifier. Generated on mount (unless a
  // persisted one is restored); sent with every chat call. Reset rotates it.
  const [conversationId, setConversationId] = useState<string | null>(() => generateConversationId());
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const conversationIdRef = useRef<string | null>(conversationId);
  useEffect(() => { conversationIdRef.current = conversationId; }, [conversationId]);

  const hasUploadInFlight = attachments.some((a) => a.status === 'uploading');
  const hasReadyAttachments = attachments.some((a) => a.status === 'ready');
  const canSend = !hasUploadInFlight && (!!input.trim() || hasReadyAttachments);

  const effectiveMeta = useMemo(
    () => (capturedLead ? { ...meta, ...capturedLead } : meta),
    [meta, capturedLead],
  );
  // Both halves set in the CloudTrain dashboard: whether this widget asks
  // (its own setting) and what (the agent's lead fields).
  const leadFields = useMemo(() => fetched?.lead_fields ?? [], [fetched]);
  const preChatFields = useMemo<PreChatField[]>(
    () => leadFields.map((f) => ({
      name: f.name,
      label: f.label,
      type: f.type === 'email' ? 'email-address' : f.type === 'phone' ? 'phone-pad' : 'default',
      required: f.required,
    })),
    [leadFields],
  );
  const isPreChatBlocking = !!fetched?.pre_chat && preChatFields.length > 0 && !capturedLead;

  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<TextInput>(null);
  const scrollRef = useRef<ScrollView>(null);
  const pulseAnim = useRef(new Animated.Value(0)).current;

  const displayName = botName ?? fetched?.name ?? 'AI Assistant';
  const displayAvatar = avatarUrl ?? fetched?.logo ?? null;
  const allowedMediaTypes = fetched?.capabilities?.allowed_media_types ?? [];
  const attachEnabled = !!documentPicker && hasAttachableType(allowedMediaTypes);

  useEffect(() => {
    // Always fetch agent metadata even when name + avatar come from props,
    // because capabilities (plan-derived, e.g. which media types are
    // attachable) come from the same endpoint.
    let cancelled = false;
    client
      .getAgent()
      .then(agent => {
        if (!cancelled) setFetched(agent);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [client]);

  useEffect(() => {
    if (!persistenceEnabled || !asyncStorage) return;
    let cancelled = false;
    asyncStorage
      .getItem(storageKey)
      .then((raw) => {
        if (cancelled || !raw) return;
        try {
          const parsed = JSON.parse(raw) as {
            v?: number;
            savedAt?: number;
            messages?: Message[];
            lead?: CapturedLead;
            conversationId?: string;
          };
          if (parsed.v !== 1 && parsed.v !== 2 && parsed.v !== 3) return;
          if (!Array.isArray(parsed.messages)) return;
          if (persistTtlHours > 0 && typeof parsed.savedAt === 'number') {
            const ageMs = Date.now() - parsed.savedAt;
            if (ageMs > persistTtlHours * 60 * 60 * 1000) {
              asyncStorage!.removeItem(storageKey).catch(() => {});
              return;
            }
          }
          if (parsed.messages.length > 0) {
            setMessages(parsed.messages);
          }
          if ((parsed.v === 2 || parsed.v === 3) && parsed.lead && typeof parsed.lead === 'object') {
            setCapturedLead(parsed.lead);
          }
          if (parsed.v === 3 && typeof parsed.conversationId === 'string') {
            setConversationId(parsed.conversationId);
          }
        } catch {
          // Corrupt entry — leave it; next save will overwrite.
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [persistenceEnabled, storageKey, persistTtlHours]);

  const persist = (msgs: Message[], lead: CapturedLead | null, convId: string | null) => {
    if (!persistenceEnabled || !asyncStorage) return;
    if (msgs.length === 0 && !lead && !convId) {
      asyncStorage.removeItem(storageKey).catch(() => {});
      return;
    }
    asyncStorage
      .setItem(
        storageKey,
        JSON.stringify({
          v: 3,
          savedAt: Date.now(),
          messages: msgs,
          lead: lead ?? undefined,
          conversationId: convId ?? undefined,
        }),
      )
      .catch(() => {});
  };

  const persistMessages = (msgs: Message[]) => persist(msgs, capturedLead, conversationId);

  useEffect(() => {
    if (hasOpenedOnce || isOpen) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, { toValue: 1, duration: 1200, easing: Easing.out(Easing.ease), useNativeDriver: true }),
        Animated.timing(pulseAnim, { toValue: 0, duration: 1200, easing: Easing.in(Easing.ease), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [hasOpenedOnce, isOpen, pulseAnim]);

  const scrollToBottom = () => {
    requestAnimationFrame(() => scrollRef.current?.scrollToEnd({ animated: true }));
  };

  const updateAttachment = (localId: string, patch: Partial<Attachment>) => {
    setAttachments((prev) => prev.map((a) => (a.localId === localId ? { ...a, ...patch } : a)));
  };

  const uriToBlob = async (uri: string, mimeType: string | undefined): Promise<Blob> => {
    const response = await fetch(uri);
    const blob = await response.blob();
    const type = mimeType ?? blob.type ?? 'application/octet-stream';
    // RN's Blob.type is often empty; slice(...) produces a Blob with the desired type.
    try {
      return blob.slice(0, blob.size, type);
    } catch {
      return blob;
    }
  };

  const startUpload = async (asset: DocumentAsset) => {
    const localId = generateConversationId();
    const abortController = new AbortController();
    const size = asset.size ?? 0;
    const mimeType = asset.mimeType ?? 'application/octet-stream';
    setAttachments((prev) => [
      ...prev,
      { localId, name: asset.name, size, mimeType, status: 'uploading', progress: 0, abortController },
    ]);

    const convId = conversationIdRef.current;
    if (!convId) {
      updateAttachment(localId, { status: 'error', error: 'No conversation.', abortController: undefined });
      return;
    }

    try {
      const blob = await uriToBlob(asset.uri, asset.mimeType);
      const result = await client.uploadFile(blob, {
        conversation_id: convId,
        signal: abortController.signal,
        onProgress: (fraction) => updateAttachment(localId, { progress: fraction }),
      });
      updateAttachment(localId, {
        status: 'ready',
        progress: 1,
        messageId: result.message_id,
        abortController: undefined,
      });
    } catch (error) {
      const isAbort =
        abortController.signal.aborted ||
        (error as { name?: string })?.name === 'AbortError' ||
        ((error as Error)?.message ?? '').toLowerCase().includes('abort');
      if (isAbort) {
        setAttachments((prev) => prev.filter((a) => a.localId !== localId));
        return;
      }
      const message = error instanceof Error ? error.message : 'Upload failed.';
      console.warn('[cloudtrain] upload failed', { name: asset.name, mimeType, size, error });
      updateAttachment(localId, { status: 'error', error: message, abortController: undefined });
    }
  };

  const onPickFile = async () => {
    if (!documentPicker) {
      setAttachmentError('File picker not available. Install expo-document-picker.');
      return;
    }
    if (attachments.length >= MAX_ATTACHMENTS) {
      setAttachmentError(`You can attach up to ${MAX_ATTACHMENTS} files.`);
      return;
    }
    setAttachmentError(null);
    try {
      const result = await documentPicker.getDocumentAsync({
        type: acceptFor(allowedMediaTypes),
        multiple: true,
        copyToCacheDirectory: true,
      });
      const assets: DocumentAsset[] = [];
      if ('assets' in result && result.assets) {
        if ('canceled' in result && result.canceled) return;
        assets.push(...result.assets);
      } else if ('type' in result) {
        if (result.type === 'cancel') return;
        assets.push({ uri: result.uri, name: result.name, size: result.size, mimeType: result.mimeType });
      }
      let currentCount = attachments.length;
      for (const asset of assets) {
        if (currentCount >= MAX_ATTACHMENTS) {
          setAttachmentError(`You can attach up to ${MAX_ATTACHMENTS} files.`);
          break;
        }
        if ((asset.size ?? 0) > MAX_ATTACHMENT_BYTES) {
          setAttachmentError(`"${asset.name}" exceeds the ${Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024)}MB limit.`);
          continue;
        }
        currentCount++;
        void startUpload(asset);
      }
    } catch (err) {
      setAttachmentError(err instanceof Error ? err.message : 'Failed to pick file.');
    }
  };

  const removeAttachment = async (localId: string) => {
    const attachment = attachments.find((a) => a.localId === localId);
    if (!attachment) return;
    if (attachment.status === 'uploading' && attachment.abortController) {
      attachment.abortController.abort();
      return;
    }
    setAttachments((prev) => prev.filter((a) => a.localId !== localId));
    if (attachmentError) setAttachmentError(null);
    if (attachment.messageId !== undefined) {
      try {
        await client.deleteUpload(attachment.messageId);
      } catch {
        // Storage sweep will collect it; no need to surface to the user.
      }
    }
  };

  const upsertAi = (content: string, isError = false) => {
    setMessages(prev => {
      const last = prev[prev.length - 1];
      if (last?.role === 'ai') {
        return [...prev.slice(0, -1), { role: 'ai', content, isError }];
      }
      return [...prev, { role: 'ai', content, isError }];
    });
  };

  const sendMessage = async (message: string, attachmentsSnapshot?: MessageAttachment[]) => {
    if (!message.trim() && (!attachmentsSnapshot || attachmentsSnapshot.length === 0)) return;
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      setIsLoading(true);
      setIsStreaming(true);
      const userMsg: Message = { role: 'user', content: message };
      if (attachmentsSnapshot && attachmentsSnapshot.length > 0) userMsg.attachments = attachmentsSnapshot;
      setMessages(prev => [...prev, userMsg]);
      scrollToBottom();
      onMessageSent?.({ text: message });

      const apiMessages = [...messages, { role: 'user' as const, content: message }].map(m => ({
        role: (m.role === 'ai' ? 'assistant' : m.role) as 'user' | 'assistant',
        content: m.content,
      }));

      const reveal = new StreamReveal({
        signal: controller.signal,
        charDelayMs: revealDelayMs,
        onUpdate: (text) => {
          setIsLoading(false);
          upsertAi(text);
          scrollToBottom();
        },
      });

      let quickReplies: string[] = [];
      if (streamingFetch) {
        await client.chatStream({
          messages: apiMessages,
          meta: effectiveMeta,
          conversation_id: conversationId ?? undefined,
          signal: controller.signal,
          onChunk: (chunk) => reveal.feed(chunk),
          onComplete: () => reveal.complete(),
          // Only a conversation the server keeps can have them.
          ...(conversationId ? { onQuickReplies: (replies: string[]) => { quickReplies = replies; } } : {}),
        });
      } else {
        // Bare RN fallback: non-streaming chat() + feed the full response
        // into StreamReveal so the char-paced animation still plays.
        const result = await client.chat({
          messages: apiMessages,
          meta: effectiveMeta,
          conversation_id: conversationId ?? undefined,
          signal: controller.signal,
        });
        reveal.feed(result.choices[0]?.message?.content ?? '');
        reveal.complete();
        quickReplies = result.choices[0]?.message?.quick_replies ?? [];
      }
      await reveal.done;
      // Put on the reply once it is all shown, so the buttons never appear
      // under half a sentence.
      if (quickReplies.length) {
        setMessages(prev => {
          const last = prev[prev.length - 1];
          return last?.role === 'ai' ? [...prev.slice(0, -1), { ...last, quickReplies }] : prev;
        });
      }
      const userPersisted: Message = { role: 'user', content: message };
      if (attachmentsSnapshot && attachmentsSnapshot.length > 0) userPersisted.attachments = attachmentsSnapshot;
      persistMessages([
        ...messages,
        userPersisted,
        { role: 'ai', content: reveal.text, ...(quickReplies.length ? { quickReplies } : {}) },
      ]);
      onMessageReceived?.({ text: reveal.text });
    } catch (error) {
      const isAbort =
        controller.signal.aborted ||
        (error as { name?: string })?.name === 'AbortError' ||
        ((error as Error)?.message ?? '').toLowerCase().includes('abort');
      if (!isAbort) {
        onError?.(error);
        setMessages(prev => {
          const last = prev[prev.length - 1];
          const base = last?.role === 'ai' ? prev.slice(0, -1) : prev;
          const next: Message[] = [...base, { role: 'ai', content: 'Something went wrong.', isError: true }];
          persistMessages(next);
          return next;
        });
        scrollToBottom();
      }
    } finally {
      setIsLoading(false);
      setIsStreaming(false);
      abortRef.current = null;
    }
  };

  const onSubmit = () => {
    if (isStreaming && abortRef.current) {
      abortRef.current.abort();
      return;
    }
    if (!canSend) return;
    const msg = input.trim();
    // Snapshot ready attachments for display in the user's bubble. Server-
    // side they already exist as their own inbound rows under this
    // conversation, so the AI has them regardless — this is purely so the
    // user sees a receipt of what they sent alongside their text.
    const readyAttachments: MessageAttachment[] = attachments
      .filter((a) => a.status === 'ready')
      .map((a) => ({ name: a.name, kind: attachmentKindFromMime(a.mimeType) }));
    if (!msg && readyAttachments.length === 0) return;
    setInput('');
    setAttachments([]);
    setAttachmentError(null);
    sendMessage(msg, readyAttachments.length > 0 ? readyAttachments : undefined);
  };

  const onStop = () => {
    if (abortRef.current) abortRef.current.abort();
  };

  const requestReset = () => {
    if (messages.length === 0) return;
    setConfirmingReset(true);
  };

  const cancelReset = () => setConfirmingReset(false);

  const confirmReset = () => {
    setConfirmingReset(false);
    if (isStreaming && abortRef.current) abortRef.current.abort();
    for (const att of attachments) att.abortController?.abort();
    setAttachments([]);
    setAttachmentError(null);
    setMessages([]);
    setInput('');
    setCapturedLead(null);
    setPreChatValues({});
    setPreChatError(null);
    setPreChatFieldErrors({});
    // Rotate the conversation id so the server starts fresh — the old
    // conversation stays in the DB but this widget stops referencing it.
    setConversationId(generateConversationId());
    persist([], null, null);
    setTimeout(() => inputRef.current?.focus(), 0);
    onConversationReset?.();
  };

  // The visitor's country as the server saw it, else the device's region.
  useEffect(() => {
    if (!fetched || phoneCountry) return;
    let locale: string | undefined;
    try {
      locale = Intl.DateTimeFormat().resolvedOptions().locale;
    } catch {
      locale = undefined;
    }
    setPhoneCountry(defaultPhoneCountry(fetched.visitor_country, locale));
  }, [fetched, phoneCountry]);

  const clearFieldError = (name: string) =>
    setPreChatFieldErrors((prev) => {
      if (!prev[name]) return prev;
      const { [name]: _fixed, ...rest } = prev;
      return rest;
    });

  /**
   * Validation is the server's: the form is posted as a lead, and what it
   * says is wrong is shown under each field. Only a required field left
   * empty, or no way to reach the person, is caught here first. The lead is
   * saved now, not at the first message, so someone who fills the form in
   * and leaves is still a lead.
   */
  const submitPreChat = async () => {
    if (preChatSubmitting) return;
    const empty = preChatFields.filter((f) => f.required && !(preChatValues[f.name] ?? '').trim());
    if (empty.length > 0) {
      setPreChatFieldErrors(Object.fromEntries(empty.map((f) => [f.name, 'Required.'])));
      return;
    }
    if (lacksContact(leadFields, preChatValues)) {
      setPreChatError(LACKS_CONTACT_MESSAGE);
      return;
    }
    const captured: CapturedLead = {};
    for (const field of preChatFields) {
      const v = (preChatValues[field.name] ?? '').trim();
      if (!v) continue;
      captured[field.name] = v;
      // The server reads a number without its code as this country's.
      if (field.type === 'phone-pad' && phoneCountry) captured[`${field.name}_country`] = phoneCountry;
    }

    setPreChatSubmitting(true);
    try {
      const result = await client.submitLead(captured);
      const refused = result.ok ? null : result as Extract<SubmitLeadResult, { ok: false }>;
      if (refused && refused.code !== 'lead_limit_reached' && refused.status < 500) {
        // Fixable by the visitor: say where. The business being out of
        // leads, or the server failing, is not theirs to fix - they chat.
        setPreChatFieldErrors(refused.fields);
        setPreChatError(Object.keys(refused.fields).length > 0 ? null : refused.message);
        return;
      }
    } catch {
      // Unreachable: let them chat. The values still go with the first
      // message, and the server saves the lead from there.
    } finally {
      setPreChatSubmitting(false);
    }

    setCapturedLead(captured);
    setPreChatError(null);
    setPreChatFieldErrors({});
    persist(messages, captured, conversationId);
    onLeadCaptured?.(captured);
    setTimeout(() => inputRef.current?.focus(), 50);
  };

  const open = () => {
    setIsOpen(true);
    setHasOpenedOnce(true);
    setTimeout(() => inputRef.current?.focus(), 300);
    onChatOpened?.();
  };

  const close = () => {
    setIsOpen(false);
    onChatClosed?.();
  };

  const retryLastMessage = () => {
    const lastUserIdx = messages.map(m => m.role).lastIndexOf('user');
    if (lastUserIdx === -1) return;
    const last = messages[lastUserIdx];
    setMessages(messages.slice(0, lastUserIdx));
    sendMessage(last.content, last.attachments);
  };

  const fabPositionStyle = position === 'bottom-left' ? styles.fabLeft : styles.fabRight;
  const pulseRingStyle = {
    transform: [{ scale: pulseAnim.interpolate({ inputRange: [0, 1], outputRange: [1, 1.4] }) }],
    opacity: pulseAnim.interpolate({ inputRange: [0, 1], outputRange: [0.35, 0] }),
  };

  const panel = (
    <>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.modalRoot}
        >
          <ChatHeader
            botName={displayName}
            avatarUrl={displayAvatar}
            theme={theme}
            onClose={inline ? undefined : close}
            onReset={messages.length > 0 ? requestReset : undefined}
          />

          {messages.length === 0 && isPreChatBlocking ? (
            <ScrollView contentContainerStyle={styles.emptyContent} keyboardShouldPersistTaps="handled">
              <View style={styles.preChatInner}>
                <View style={[styles.avatarLg, { backgroundColor: theme.primary }]}>
                  {displayAvatar ? (
                    <Image source={{ uri: displayAvatar }} style={styles.avatarLg} resizeMode="cover" />
                  ) : (
                    <View style={{ transform: [{ translateY: 3 }] }}>
                      <ChatIcon size={24} color={theme.messageIcon} />
                    </View>
                  )}
                </View>
                <Text style={[styles.welcome, { color: theme.foreground }]}>{welcomeMessage}</Text>
                <Text style={[styles.welcomeSub, { color: theme.mutedForeground }]}>
                  {welcomeSubtitle ?? 'Tell us a bit about you to get started.'}
                </Text>
                <View style={styles.preChatFields}>
                  {preChatFields.map((field) => {
                    const error = preChatFieldErrors[field.name];
                    const input = (
                      <TextInput
                        value={preChatValues[field.name] ?? ''}
                        onChangeText={(text) => {
                          setPreChatValues((prev) => ({ ...prev, [field.name]: text }));
                          if (preChatError) setPreChatError(null);
                          clearFieldError(field.name);
                        }}
                        editable={!preChatSubmitting}
                        placeholderTextColor={theme.mutedForeground}
                        keyboardType={field.type === 'email-address' ? 'email-address' : field.type === 'phone-pad' ? 'phone-pad' : 'default'}
                        autoCapitalize={field.type === 'email-address' ? 'none' : 'sentences'}
                        textContentType={field.type === 'phone-pad' ? 'telephoneNumber' : field.type === 'email-address' ? 'emailAddress' : field.name === 'name' ? 'name' : undefined}
                        style={[
                          styles.preChatInput,
                          field.type === 'phone-pad' && styles.preChatPhoneInput,
                          {
                            color: theme.foreground,
                            borderColor: error ? theme.destructive : theme.border,
                            backgroundColor: theme.background,
                          },
                        ]}
                      />
                    );
                    return (
                      <View key={field.name} style={styles.preChatField}>
                        <Text style={[styles.preChatLabel, { color: theme.foreground }]}>
                          {field.label}
                          {field.required ? <Text style={{ color: theme.destructive }}> *</Text> : null}
                        </Text>
                        {field.type === 'phone-pad' ? (
                          <View style={styles.preChatPhoneRow}>
                            <CountryPicker
                              value={phoneCountry}
                              onChange={(code) => {
                                setPhoneCountry(code);
                                clearFieldError(field.name);
                              }}
                              theme={theme}
                              disabled={preChatSubmitting}
                            />
                            {input}
                          </View>
                        ) : input}
                        {error ? (
                          <Text style={[styles.preChatFieldError, { color: theme.destructive }]}>{error}</Text>
                        ) : null}
                      </View>
                    );
                  })}
                  {preChatError && (
                    <Text style={[styles.preChatError, { color: theme.destructive }]}>{preChatError}</Text>
                  )}
                </View>
                <Pressable
                  onPress={submitPreChat}
                  disabled={preChatSubmitting}
                  style={({ pressed }) => [
                    styles.preChatSubmit,
                    { backgroundColor: pressed || preChatSubmitting ? theme.primary + 'd9' : theme.primary },
                  ]}
                >
                  <Text style={[styles.preChatSubmitText, { color: theme.primaryForeground }]}>
                    {preChatSubmitting ? 'One moment…' : 'Continue'}
                  </Text>
                </Pressable>
              </View>
            </ScrollView>
          ) : messages.length === 0 ? (
            <ScrollView contentContainerStyle={styles.emptyContent} keyboardShouldPersistTaps="handled">
              <View style={styles.emptyInner}>
                <View style={[styles.avatarLg, { backgroundColor: theme.primary }]}>
                  {displayAvatar ? (
                    <Image source={{ uri: displayAvatar }} style={styles.avatarLg} resizeMode="cover" />
                  ) : (
                    <View style={{ transform: [{ translateY: 3 }] }}>
                      <ChatIcon size={24} color={theme.messageIcon} />
                    </View>
                  )}
                </View>
                <Text style={[styles.welcome, { color: theme.foreground }]}>{welcomeMessage}</Text>
                <Text style={[styles.welcomeSub, { color: theme.mutedForeground }]}>
                  {welcomeSubtitle ??
                    (chatSuggestions.length > 0
                      ? 'Ask me anything or try a suggestion below.'
                      : 'Ask me anything to get started.')}
                </Text>
                {chatSuggestions.length > 0 && (
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.suggestionsRow}
                    keyboardShouldPersistTaps="handled"
                  >
                    {chatSuggestions.map((s, i) => (
                      <Pressable
                        key={i}
                        onPress={() => sendMessage(s)}
                        style={({ pressed }) => [
                          styles.suggestion,
                          { borderColor: theme.border, backgroundColor: pressed ? theme.accent : theme.accent + '66' },
                        ]}
                      >
                        <Text style={[styles.suggestionText, { color: theme.foreground }]}>{s}</Text>
                      </Pressable>
                    ))}
                  </ScrollView>
                )}
              </View>
            </ScrollView>
          ) : (
            <ScrollView
              ref={scrollRef}
              style={styles.messagesScroll}
              contentContainerStyle={styles.messagesContent}
              onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: true })}
              keyboardShouldPersistTaps="handled"
            >
              {messages.map((m, idx) => (
                <ChatBubble
                  key={idx}
                  message={m}
                  theme={theme}
                  avatar={{ src: displayAvatar }}
                  onRetry={idx === messages.length - 1 && m.isError ? retryLastMessage : undefined}
                />
              ))}
              {/* The latest reply's only: an older one's times are no longer the question. */}
              {!isStreaming && (messages[messages.length - 1]?.quickReplies?.length ?? 0) > 0 && (
                <View style={styles.quickReplies} accessibilityRole="menu" accessibilityLabel="Quick replies">
                  {messages[messages.length - 1]!.quickReplies!.map((reply) => (
                    <Pressable
                      key={reply}
                      onPress={() => sendMessage(reply)}
                      accessibilityRole="button"
                      style={({ pressed }) => [
                        styles.suggestion,
                        { borderColor: theme.border, backgroundColor: pressed ? theme.accent : theme.accent + '66' },
                      ]}
                    >
                      <Text style={[styles.suggestionText, { color: theme.foreground }]}>{reply}</Text>
                    </Pressable>
                  ))}
                </View>
              )}
              {isLoading && (
                <ChatBubble
                  message={{ content: '', role: 'ai' }}
                  isLoading
                  theme={theme}
                  avatar={{ src: displayAvatar }}
                />
              )}
            </ScrollView>
          )}

          <View style={styles.inputWrap}>
            {!isPreChatBlocking && attachments.length > 0 && (
              <View style={styles.chipRow}>
                {attachments.map((att) => (
                  <View
                    key={att.localId}
                    style={[
                      styles.chip,
                      {
                        borderColor: att.status === 'error' ? theme.destructive : theme.border,
                        backgroundColor: att.status === 'error' ? theme.destructive + '1a' : theme.accent + '66',
                      },
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      style={[styles.chipText, { color: theme.foreground }]}
                    >
                      {att.name}
                    </Text>
                    {att.status === 'uploading' && (
                      <Text style={[styles.chipMeta, { color: theme.mutedForeground }]}>
                        {Math.round(att.progress * 100)}%
                      </Text>
                    )}
                    {att.status === 'error' && (
                      <Text style={[styles.chipMeta, { color: theme.destructive }]}>Failed</Text>
                    )}
                    <Pressable
                      onPress={() => removeAttachment(att.localId)}
                      accessibilityLabel={`Remove ${att.name}`}
                      style={styles.chipRemove}
                    >
                      <Text style={[styles.chipRemoveText, { color: theme.mutedForeground }]}>×</Text>
                    </Pressable>
                  </View>
                ))}
              </View>
            )}
            {!isPreChatBlocking && attachmentError && (
              <Text style={[styles.attachError, { color: theme.destructive }]}>{attachmentError}</Text>
            )}
            {!isPreChatBlocking && (
              <ChatInput
                ref={inputRef}
                value={input}
                onChange={setInput}
                onSubmit={onSubmit}
                onStop={onStop}
                isStreaming={isStreaming}
                theme={theme}
                canSend={canSend}
                onPickFile={attachEnabled ? onPickFile : undefined}
                attachDisabled={attachments.length >= MAX_ATTACHMENTS}
              />
            )}
            {!hideBranding && (
              <Pressable onPress={() => Linking.openURL('https://cloudtrain.ai')}>
                <Text style={[styles.poweredBy, { color: theme.mutedForeground, borderTopColor: theme.border }]}>
                  Powered by <Text style={{ color: theme.foreground, fontWeight: '600' }}>CloudTrain</Text>
                </Text>
              </Pressable>
            )}
          </View>
        </KeyboardAvoidingView>
        {confirmingReset && (
          <Pressable
            onPress={cancelReset}
            accessibilityRole="button"
            accessibilityLabel="Dismiss confirmation"
            style={styles.confirmOverlay}
          >
            <Pressable
              onPress={() => {}}
              style={[
                styles.confirmDialog,
                { backgroundColor: theme.background, borderColor: theme.border },
              ]}
            >
              <Text style={[styles.confirmTitle, { color: theme.foreground }]}>
                Start a new conversation?
              </Text>
              <Text style={[styles.confirmDesc, { color: theme.mutedForeground }]}>
                Your current messages will be cleared.
              </Text>
              <View style={styles.confirmActions}>
                <Pressable
                  onPress={cancelReset}
                  style={({ pressed }) => [
                    styles.confirmBtn,
                    {
                      borderColor: theme.border,
                      backgroundColor: pressed ? theme.accent : 'transparent',
                    },
                  ]}
                >
                  <Text style={[styles.confirmBtnText, { color: theme.foreground }]}>Cancel</Text>
                </Pressable>
                <Pressable
                  onPress={confirmReset}
                  style={({ pressed }) => [
                    styles.confirmBtn,
                    styles.confirmBtnPrimary,
                    { backgroundColor: pressed ? theme.primary + 'd9' : theme.primary },
                  ]}
                >
                  <Text style={[styles.confirmBtnText, { color: theme.primaryForeground }]}>New chat</Text>
                </Pressable>
              </View>
            </Pressable>
          </Pressable>
        )}
    </>
  );

  if (inline) {
    return <View style={{ flex: 1, backgroundColor: theme.background }}>{panel}</View>;
  }

  return (
    <>
      <View style={[styles.fab, fabPositionStyle]} pointerEvents="box-none">
        {!hasOpenedOnce && !isOpen && (
          <Animated.View
            style={[styles.pulseRing, { backgroundColor: theme.primary }, pulseRingStyle]}
            pointerEvents="none"
          />
        )}
        <Pressable
          onPress={open}
          accessibilityLabel="Open chat"
          style={({ pressed }) => [
            styles.fabBtn,
            { backgroundColor: theme.primary, transform: [{ scale: pressed ? 0.95 : 1 }] },
          ]}
        >
          <ChatIcon size={28} color={theme.messageIcon} />
          {displayAvatar && (
            <Image
              source={{ uri: displayAvatar }}
              onLoad={() => setFabAvatarLoaded(true)}
              style={[StyleSheet.absoluteFill, { borderRadius: 28, opacity: fabAvatarLoaded ? 1 : 0 }]}
              resizeMode="cover"
            />
          )}
        </Pressable>
      </View>

      <Modal visible={isOpen} animationType="slide" transparent onRequestClose={close} statusBarTranslucent>
        <SafeAreaProvider initialMetrics={initialWindowMetrics}>
        <SafePanelView backgroundColor={theme.background}>
        {panel}
        </SafePanelView>
        </SafeAreaProvider>
      </Modal>
    </>
  );
};

const styles = StyleSheet.create({
  fab: {
    position: 'absolute',
    bottom: 20,
    width: 56,
    height: 56,
  },
  fabRight: { right: 20 },
  fabLeft: { left: 20 },
  fabBtn: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    elevation: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 6,
  },
  pulseRing: {
    position: 'absolute',
    top: -4,
    left: -4,
    right: -4,
    bottom: -4,
    borderRadius: 32,
  },
  modalRoot: { flex: 1 },
  emptyContent: { flexGrow: 1 },
  emptyInner: {
    flex: 1,
    alignItems: 'center',
    paddingTop: 40,
    paddingHorizontal: 16,
    gap: 16,
  },
  preChatInner: {
    flex: 1,
    alignItems: 'stretch',
    paddingTop: 32,
    paddingHorizontal: 16,
    gap: 16,
  },
  preChatFields: {
    gap: 12,
    marginTop: 8,
  },
  preChatField: {
    gap: 6,
  },
  preChatLabel: {
    fontSize: 13,
    fontWeight: '500',
  },
  preChatInput: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
    fontSize: 14,
  },
  preChatPhoneRow: {
    flexDirection: 'row',
    gap: 8,
  },
  preChatPhoneInput: {
    flex: 1,
  },
  preChatFieldError: {
    fontSize: 12,
  },
  preChatError: {
    fontSize: 13,
    marginTop: 4,
  },
  preChatSubmit: {
    height: 44,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 8,
  },
  preChatSubmitText: {
    fontSize: 14,
    fontWeight: '600',
  },
  avatarLg: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  welcome: { fontSize: 16, fontWeight: '600', textAlign: 'center' },
  welcomeSub: { fontSize: 13, textAlign: 'center', marginTop: -8 },
  suggestionsRow: { gap: 8, paddingHorizontal: 8, marginTop: 8, alignItems: 'center' },
  quickReplies: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingLeft: 40, marginTop: -8 },
  suggestion: { paddingHorizontal: 16, paddingVertical: 8, borderRadius: 999, borderWidth: 1 },
  suggestionText: { fontSize: 13, fontWeight: '500' },
  messagesScroll: { flex: 1 },
  messagesContent: { padding: 16, gap: 16 },
  inputWrap: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12, gap: 8 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 6,
    paddingLeft: 8,
    paddingRight: 4,
    paddingVertical: 4,
    maxWidth: 220,
  },
  chipText: { fontSize: 12, flexShrink: 1 },
  chipMeta: { fontSize: 11 },
  chipRemove: {
    width: 18,
    height: 18,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 4,
  },
  chipRemoveText: { fontSize: 16, lineHeight: 16, fontWeight: '600' },
  attachError: { fontSize: 12 },
  poweredBy: { fontSize: 11, textAlign: 'center', paddingTop: 8, borderTopWidth: 1 },
  confirmOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    zIndex: 100,
  },
  confirmDialog: {
    width: '100%',
    maxWidth: 320,
    borderWidth: 1,
    borderRadius: 10,
    padding: 20,
    alignItems: 'center',
  },
  confirmTitle: { fontSize: 15, fontWeight: '600', marginBottom: 6, textAlign: 'center' },
  confirmDesc: { fontSize: 13, marginBottom: 16, textAlign: 'center' },
  confirmActions: { flexDirection: 'row', gap: 8, alignSelf: 'stretch' },
  confirmBtn: {
    flex: 1,
    height: 40,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmBtnPrimary: { borderColor: 'transparent' },
  confirmBtnText: { fontSize: 14, fontWeight: '500' },
});

export default CloudtrainChatbot;
