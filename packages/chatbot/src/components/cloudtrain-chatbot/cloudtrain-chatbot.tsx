import { Component, Element, Event, EventEmitter, Host, Prop, State, h } from '@stencil/core';
import { cn } from '../../utils/utils';
import Button from './/button';
import X from './x';
import Avatar from './avatar';
import ChatBubble from './chat-bubble';
import ChatFooter from './chat-footer';
import ChatHeader from './chat-header';
import { Input } from './input';
import { marked } from 'marked';
import { ClickOutside } from 'stencil-click-outside';
import { CloudTrain, StreamReveal, lacksContact, LACKS_CONTACT_MESSAGE, defaultPhoneCountry, phoneCountriesByName, type LeadField, type SubmitLeadResult } from '@cloudtrain/sdk';

type MessageAttachment = {
  name: string;
  kind: 'image' | 'audio' | 'document';
};

type Message = {
  content: string;
  role: 'ai' | 'user';
  isError?: boolean;
  attachments?: MessageAttachment[];
  /** Answers the visitor can tap instead of type - the times a booking offered. */
  quickReplies?: string[];
};

const attachmentKindFromMime = (mime: string): MessageAttachment['kind'] => {
  const t = mime.toLowerCase();
  if (t.startsWith('image/')) return 'image';
  if (t.startsWith('audio/')) return 'audio';
  return 'document';
};

/** One input of the pre-chat form, from the agent's lead fields. */
type PreChatField = {
  name: string;
  label: string;
  type: 'text' | 'email' | 'tel';
  required: boolean;
};

export type CapturedLead = Record<string, string>;

type Attachment = {
  /** Client-side id used for React-key-style tracking before the server assigns one. */
  localId: string;
  /** Server-assigned channel_messages.id once upload succeeds. */
  messageId?: number;
  file: File;
  status: 'uploading' | 'ready' | 'error';
  progress: number;
  error?: string;
  abortController?: AbortController;
};

const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const ACCEPT_BY_TYPE: Record<string, string> = {
  image: 'image/*',
  audio: 'audio/*',
  document: 'application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain',
};

const attachmentAcceptFor = (allowedTypes: string[]): string =>
  allowedTypes
    .map((t) => ACCEPT_BY_TYPE[t])
    .filter(Boolean)
    .join(',');

const hasAttachableType = (allowedTypes: string[]): boolean =>
  allowedTypes.some((t) => t in ACCEPT_BY_TYPE);

const chatConfig = {
  dimensions: {
    sm: 'sm:max-w-sm sm:max-h-[500px]',
    md: 'sm:max-w-md sm:max-h-[600px]',
    lg: 'sm:max-w-lg sm:max-h-[700px]',
    xl: 'sm:max-w-xl sm:max-h-[800px]',
    full: 'sm:w-full sm:h-full',
  },
  positions: {
    'bottom-right': 'bottom-5 right-5',
    'bottom-left': 'bottom-5 left-5',
  },
  chatPositions: {
    'bottom-right': 'sm:bottom-[calc(100%+10px)] sm:right-0',
    'bottom-left': 'sm:bottom-[calc(100%+10px)] sm:left-0',
  },
  states: {
    open: 'pointer-events-auto opacity-100 scale-100 translate-y-0',
    closed: 'pointer-events-none opacity-0 scale-95 translate-y-8',
  },
};

@Component({
  tag: 'cloudtrain-chatbot',
  styleUrl: 'cloudtrain-chatbot.css',
  shadow: true,
})
export class CloudTrainChatbot {
  @Element() private hostEl!: HTMLElement;
  @Prop() apiKey!: string;
  @Prop() baseUrl: string = 'https://cloudtrain.ai';
  @Prop() chatSuggestions: string[] = [];
  @Prop() theme: 'light' | 'dark' | 'system' = 'system';
  @Prop() meta: Object = {};
  @Prop() hideBranding: boolean = false;
  @Prop() botName?: string;
  @Prop() avatarUrl?: string;
  @Prop() welcomeMessage: string = 'How can I help you today?';
  @Prop() welcomeSubtitle?: string;
  @Prop() position: 'bottom-right' | 'bottom-left' = 'bottom-right';
  /**
   * Milliseconds between each character reveal in the streaming animation.
   * `0` (default) shows characters as fast as they arrive from the network.
   * A positive value (e.g. `20`) produces a typewriter effect.
   */
  @Prop() revealDelayMs: number = 0;
  /**
   * If true, the chat panel opens automatically when the chatbot mounts.
   * Useful for demos, onboarding flows, or pages where engagement is desired.
   */
  @Prop() defaultOpen: boolean = false;
  /**
   * Render the chat in the page instead of as a floating widget: no button
   * in the corner, no close button, always open. The chat fills the element
   * it is placed in, so give that element a height (a full-page chat link
   * uses `height: 100dvh`).
   */
  @Prop({ reflect: true }) inline: boolean = false;
  /**
   * Persist the conversation in localStorage so it survives page reloads
   * and navigations. Set to `false` to disable persistence entirely.
   */
  @Prop() persistConversation: boolean = true;
  /**
   * How long (in hours) to keep a persisted conversation before discarding
   * on next load. Defaults to 7 days. Pass `0` to keep indefinitely.
   */
  @Prop() persistTtlHours: number = 24 * 7;
  /**
   * Override the localStorage key used to persist the conversation.
   * Defaults to `cloudtrain-chat:<apiKey-suffix>` for per-agent isolation.
   */
  @Prop() persistStorageKey?: string;

  /** Fired when the chat panel opens. */
  @Event({ eventName: 'chatOpened' }) chatOpened!: EventEmitter<void>;
  /** Fired when the chat panel closes. */
  @Event({ eventName: 'chatClosed' }) chatClosed!: EventEmitter<void>;
  /** Fired when the user submits a message. Detail: the message text. */
  @Event({ eventName: 'messageSent' }) messageSent!: EventEmitter<{ text: string }>;
  /** Fired when a complete AI reply has finished streaming. Detail: the final text. */
  @Event({ eventName: 'messageReceived' }) messageReceived!: EventEmitter<{ text: string }>;
  /** Fired when the user resets the conversation. */
  @Event({ eventName: 'conversationReset' }) conversationReset!: EventEmitter<void>;
  /** Fired when an error happens during send/stream. Detail: error message. */
  @Event({ eventName: 'errorOccurred' }) errorOccurred!: EventEmitter<{ message: string }>;
  /**
   * Fired when the visitor submits the pre-chat form. Detail: the values, by
   * lead field name. For the page's own tracking (a conversion, a pixel); the
   * lead itself is saved by CloudTrain with the first message.
   */
  @Event({ eventName: 'leadCaptured' }) leadCaptured!: EventEmitter<CapturedLead>;

  @State() private fetchedName: string | null = null;
  @State() private fetchedAvatar: string | null = null;
  @State() private fabAvatarLoaded = false;
  @State() private allowedMediaTypes: string[] = [];

  private _client?: CloudTrain;
  private _clientConfig = '';
  private _agentFetchedFor?: string;
  @State() private isOpen = false;
  @State() private hasOpenedOnce = false;
  @State() private isAtBottom = false;
  @State() private isScrollable = false;
  @State() private isLoading = false;
  @State() private isStreaming = false;
  @State() private announcement = '';
  @State() private input: string = '';
  @State() private messages: Message[] = [];
  @State() private confirmingReset = false;
  @State() private capturedLead: CapturedLead | null = null;
  @State() private preChatValues: CapturedLead = {};
  /**
   * The pre-chat form, both halves set in the CloudTrain dashboard: whether
   * this widget asks (its own setting) and what (the agent's lead fields).
   */
  @State() private fetchedLeadFields: LeadField[] = [];
  @State() private preChatEnabled = false;
  @State() private preChatError: string | null = null;
  /** What the server said is wrong with each field, by name. */
  @State() private preChatFieldErrors: Record<string, string> = {};
  @State() private preChatSubmitting = false;
  /**
   * The country picked beside a phone field, sent with the number so the
   * server can read one written without its code. Starts at the visitor's.
   */
  @State() private phoneCountry: string | undefined;
  private _phoneCountries?: ReturnType<typeof phoneCountriesByName>;
  private get phoneCountries() {
    return (this._phoneCountries ??= phoneCountriesByName(typeof navigator !== 'undefined' ? navigator.language : undefined));
  }
  /**
   * Server-side conversation identifier. Generated on first mount and
   * persisted alongside messages so the same conversation resumes across
   * reloads. Sent with every chat call — the server persists the message
   * history under this key and returns replies contextualized by it.
   * Reset (`New chat`) generates a fresh UUID → fresh conversation.
   */
  @State() private conversationId: string | null = null;
  @State() private attachments: Attachment[] = [];
  @State() private attachmentError: string | null = null;

  private fileInputRef: HTMLInputElement | null = null;

  private messagesRef: HTMLDivElement | null = null;
  private inputRef: HTMLInputElement | null = null;
  private panelRef: HTMLDivElement | null = null;
  private abortController: AbortController | null = null;
  private savedScrollY = 0;
  private originalBodyStyles: {
    overflow: string;
    position: string;
    top: string;
    left: string;
    right: string;
    width: string;
  } | null = null;

  private getTheme(theme: 'light' | 'dark' | 'system') {
    return theme === 'system' ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : theme;
  }

  private get activeTheme(): 'light' | 'dark' {
    return this.getTheme(this.theme);
  }

  private get clientConfig(): string {
    return `${this.apiKey}|${this.baseUrl}`;
  }

  /**
   * Built lazily so props that arrive after the component loads — e.g. set
   * during hydration under SSR — are read at use-time instead of being
   * captured once in componentWillLoad.
   */
  private get client(): CloudTrain {
    if (!this._client || this._clientConfig !== this.clientConfig) {
      this._clientConfig = this.clientConfig;
      this._client = new CloudTrain({ apiKey: this.apiKey, baseUrl: this.baseUrl });
    }
    return this._client;
  }

  private get storageKey(): string {
    return this.persistStorageKey ?? 'cloudtrain-chat';
  }

  private loadPersisted(): { messages: Message[]; lead: CapturedLead | null; conversationId: string | null } | null {
    if (!this.persistConversation || typeof window === 'undefined' || !window.localStorage) {
      return null;
    }
    try {
      const raw = window.localStorage.getItem(this.storageKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as {
        v?: number;
        savedAt?: number;
        messages?: Message[];
        lead?: CapturedLead;
        conversationId?: string;
      };
      if (parsed.v !== 1 && parsed.v !== 2 && parsed.v !== 3) return null;
      if (!Array.isArray(parsed.messages)) return null;
      if (this.persistTtlHours > 0 && typeof parsed.savedAt === 'number') {
        const ageMs = Date.now() - parsed.savedAt;
        if (ageMs > this.persistTtlHours * 60 * 60 * 1000) {
          window.localStorage.removeItem(this.storageKey);
          return null;
        }
      }
      const lead = (parsed.v === 2 || parsed.v === 3) && parsed.lead && typeof parsed.lead === 'object' ? parsed.lead : null;
      const conversationId = parsed.v === 3 && typeof parsed.conversationId === 'string' ? parsed.conversationId : null;
      return { messages: parsed.messages, lead, conversationId };
    } catch {
      return null;
    }
  }

  private persist(messages: Message[], lead: CapturedLead | null, conversationId: string | null): void {
    if (!this.persistConversation || typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    try {
      if (messages.length === 0 && !lead && !conversationId) {
        window.localStorage.removeItem(this.storageKey);
        return;
      }
      window.localStorage.setItem(
        this.storageKey,
        JSON.stringify({
          v: 3,
          savedAt: Date.now(),
          messages,
          lead: lead ?? undefined,
          conversationId: conversationId ?? undefined,
        }),
      );
    } catch {
      // Quota exceeded, storage disabled, etc. — fail silently.
    }
  }

  private persistMessages(messages: Message[]): void {
    this.persist(messages, this.capturedLead, this.conversationId);
  }

  private get effectiveMeta(): Record<string, unknown> {
    const base = this.meta as Record<string, unknown>;
    return this.capturedLead ? { ...base, ...this.capturedLead } : base;
  }

  private get preChatFields(): PreChatField[] {
    return this.fetchedLeadFields.map((f) => ({
      name: f.name,
      label: f.label,
      type: f.type === 'phone' ? 'tel' : f.type,
      required: f.required,
    }));
  }

  private get isPreChatBlocking(): boolean {
    return this.preChatEnabled
      && this.preChatFields.length > 0
      && !this.capturedLead;
  }

  componentWillLoad() {
    const persisted = this.loadPersisted();
    if (persisted) {
      if (persisted.messages.length > 0) this.messages = persisted.messages;
      if (persisted.lead) this.capturedLead = persisted.lead;
      this.conversationId = persisted.conversationId;
    }
    // Generate a fresh conversation id if we didn't restore one — either no
    // persisted state, or v1/v2 storage from a pre-channel version. From
    // this point on the server owns the message history under this key.
    if (!this.conversationId && typeof crypto !== 'undefined' && crypto.randomUUID) {
      this.conversationId = crypto.randomUUID();
    }
    if (this.inline) {
      // In the page, nothing opens it: it is open from the first paint,
      // with no body lock, no focus trap and no keyboard popping up.
      this.isOpen = true;
      this.hasOpenedOnce = true;
    } else if (this.defaultOpen) {
      // Defer to after first render so the open transition plays.
      setTimeout(() => {
        if (!this.isOpen) this.toggleChat();
      }, 0);
    }
  }

  componentWillRender() {
    // Always fetch agent metadata when an apiKey is present — even when
    // both name and avatar are passed as props — because capabilities
    // (plan-derived, e.g. which media types are attachable) come from the
    // same endpoint. Dirty-checked on client config, so an apiKey that
    // arrives after load — e.g. set during SSR hydration — triggers a
    // (re)fetch.
    if (this.apiKey && this._agentFetchedFor !== this.clientConfig) {
      this._agentFetchedFor = this.clientConfig;
      this.loadAgent();
    }
  }

  connectedCallback() {
    document.addEventListener('keydown', this.handleKeydown);
  }

  disconnectedCallback() {
    document.removeEventListener('keydown', this.handleKeydown);
    window.visualViewport?.removeEventListener('resize', this.handleViewportChange);
    window.visualViewport?.removeEventListener('scroll', this.handleViewportChange);
    if (this.originalBodyStyles) this.unlockBodyScroll();
  }

  private handleViewportChange = () => {
    if (!this.isOpen || !this.panelRef) return;
    const vv = window.visualViewport;
    if (!vv) return;
    const inset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    this.panelRef.style.setProperty('--ct-kb-inset', `${inset}px`);
  };

  private preventOutsideTouch = (e: TouchEvent) => {
    const target = e.target as Node;
    if (this.messagesRef && this.messagesRef.contains(target)) return;
    e.preventDefault();
  };

  private lockBodyScroll() {
    if (this.originalBodyStyles) return;
    this.savedScrollY = window.scrollY;
    const s = document.body.style;
    this.originalBodyStyles = {
      overflow: s.overflow,
      position: s.position,
      top: s.top,
      left: s.left,
      right: s.right,
      width: s.width,
    };
    s.overflow = 'hidden';
    s.position = 'fixed';
    s.top = `-${this.savedScrollY}px`;
    s.left = '0';
    s.right = '0';
    s.width = '100%';
    document.addEventListener('touchmove', this.preventOutsideTouch, { passive: false });
  }

  private unlockBodyScroll() {
    document.removeEventListener('touchmove', this.preventOutsideTouch);
    if (!this.originalBodyStyles) return;
    const s = document.body.style;
    s.overflow = this.originalBodyStyles.overflow;
    s.position = this.originalBodyStyles.position;
    s.top = this.originalBodyStyles.top;
    s.left = this.originalBodyStyles.left;
    s.right = this.originalBodyStyles.right;
    s.width = this.originalBodyStyles.width;
    this.originalBodyStyles = null;
    window.scrollTo(0, this.savedScrollY);
  }

  private handleKeydown = (e: KeyboardEvent) => {
    if (!this.isOpen) return;
    if (e.key === 'Escape') {
      if (this.confirmingReset) {
        this.confirmingReset = false;
      } else if (!this.inline) {
        this.toggleChat();
      }
      return;
    }
    // A floating chat traps focus like a dialog; one in the page does not.
    if (e.key === 'Tab' && this.panelRef && !this.inline) {
      const focusables = Array.from(
        this.panelRef.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = this.hostEl.shadowRoot?.activeElement as HTMLElement | null;
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  private loadAgent = async () => {
    try {
      const agent = await this.client.getAgent();
      this.fetchedName = agent.name;
      this.fetchedAvatar = agent.logo;
      this.allowedMediaTypes = agent.capabilities.allowed_media_types;
      this.fetchedLeadFields = agent.lead_fields ?? [];
      this.preChatEnabled = agent.pre_chat ?? false;
      this.phoneCountry ??= defaultPhoneCountry(
        agent.visitor_country,
        typeof navigator !== 'undefined' ? navigator.language : undefined,
      );
    } catch {
      // Endpoint not available (e.g. non-CloudTrain backend) — fall back
      // to props/defaults. allowedMediaTypes stays empty → attachment
      // control hidden, which is the safe default.
    }
  };

  @ClickOutside()
  closeOnClickOutside() {
    if (this.isOpen && !this.inline) {
      this.toggleChat();
    }
  }

  private toggleChat = () => {
    this.isOpen = !this.isOpen;
    if (this.isOpen) {
      this.hasOpenedOnce = true;
      this.lockBodyScroll();
      window.visualViewport?.addEventListener('resize', this.handleViewportChange);
      window.visualViewport?.addEventListener('scroll', this.handleViewportChange);
      requestAnimationFrame(() => this.handleViewportChange());
      setTimeout(() => {
        try {
          this.inputRef?.focus({ preventScroll: true });
        } catch {
          this.inputRef?.focus();
        }
      }, 350);
      this.chatOpened.emit();
    } else {
      window.visualViewport?.removeEventListener('resize', this.handleViewportChange);
      window.visualViewport?.removeEventListener('scroll', this.handleViewportChange);
      if (this.panelRef) this.panelRef.style.removeProperty('--ct-kb-inset');
      this.unlockBodyScroll();
      this.chatClosed.emit();
    }
  };

  private handleScroll = () => {
    if (!this.messagesRef) return;
    const { scrollTop, scrollHeight, clientHeight } = this.messagesRef;
    this.isAtBottom = scrollTop + clientHeight >= scrollHeight - 2;
    this.isScrollable = scrollHeight > clientHeight;
  };

  private scrollToBottom = () => {
    if (!this.messagesRef) return;
    setTimeout(() => {
      if (!this.messagesRef) return;
      this.messagesRef.scrollTo({
        top: this.messagesRef.scrollHeight,
        behavior: 'smooth',
      });
      this.isAtBottom = true;
      this.isScrollable = false;
    }, 100);
  };

  private requestReset = () => {
    if (this.messages.length === 0) return;
    this.confirmingReset = true;
  };

  private cancelReset = () => {
    this.confirmingReset = false;
  };

  private confirmReset = () => {
    this.confirmingReset = false;
    if (this.isStreaming && this.abortController) {
      this.abortController.abort();
    }
    for (const att of this.attachments) {
      att.abortController?.abort();
    }
    this.attachments = [];
    this.attachmentError = null;
    this.messages = [];
    this.input = '';
    this.capturedLead = null;
    this.preChatValues = {};
    this.preChatError = null;
    this.preChatFieldErrors = {};
    // Rotate the conversation id so the server starts fresh — the old
    // conversation stays in the DB under the previous key but this widget
    // won't reference it from this device again.
    this.conversationId = typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : null;
    this.persist([], null, null);
    setTimeout(() => this.inputRef?.focus(), 0);
    this.conversationReset.emit();
  };

  private updatePreChatField = (name: string, value: string) => {
    this.preChatValues = { ...this.preChatValues, [name]: value };
    if (this.preChatError) this.preChatError = null;
    if (this.preChatFieldErrors[name]) {
      const { [name]: _fixed, ...rest } = this.preChatFieldErrors;
      this.preChatFieldErrors = rest;
    }
  };

  /**
   * Validation is the server's: the form is posted as a lead, and what it
   * says is wrong is shown beside each field. Only what needs no rules -
   * a required field left empty, no way to reach the person - is caught
   * here first. The lead is saved at this point, not at the first message,
   * so someone who fills the form in and leaves is still a lead.
   */
  private submitPreChat = async (e: Event) => {
    e.preventDefault();
    if (this.preChatSubmitting) return;
    const fields = this.preChatFields;
    const empty = fields.filter((f) => f.required && !(this.preChatValues[f.name] ?? '').trim());
    if (empty.length > 0) {
      this.preChatFieldErrors = Object.fromEntries(empty.map((f) => [f.name, 'Required.']));
      return;
    }
    if (lacksContact(this.fetchedLeadFields, this.preChatValues)) {
      this.preChatError = LACKS_CONTACT_MESSAGE;
      return;
    }
    const captured: CapturedLead = {};
    for (const field of fields) {
      const v = (this.preChatValues[field.name] ?? '').trim();
      if (!v) continue;
      captured[field.name] = v;
      // The server reads a number without its code as this country's.
      if (field.type === 'tel' && this.phoneCountry) captured[`${field.name}_country`] = this.phoneCountry;
    }

    this.preChatSubmitting = true;
    try {
      const result = await this.client.submitLead(captured);
      // Spelled out: this package compiles without strictNullChecks, where
      // `!result.ok` does not narrow the union.
      const refused = result.ok ? null : result as Extract<SubmitLeadResult, { ok: false }>;
      if (refused && refused.code !== 'lead_limit_reached' && refused.status < 500) {
        // Fixable by the visitor: say where. The business being out of
        // leads, or the server failing, is not theirs to fix - they chat.
        this.preChatFieldErrors = refused.fields;
        this.preChatError = Object.keys(refused.fields).length > 0 ? null : refused.message;
        return;
      }
    } catch {
      // Unreachable: let them chat. The values still go with the first
      // message, and the server saves the lead from there.
    } finally {
      this.preChatSubmitting = false;
    }

    this.capturedLead = captured;
    this.preChatError = null;
    this.preChatFieldErrors = {};
    this.persist(this.messages, captured, this.conversationId);
    this.leadCaptured.emit(captured);
    setTimeout(() => this.inputRef?.focus(), 50);
  };

  private retryLastMessage = () => {
    if (this.isStreaming) return;
    const lastUserIdx = this.messages.map(m => m.role).lastIndexOf('user');
    if (lastUserIdx === -1) return;
    const last = this.messages[lastUserIdx];
    this.messages = this.messages.slice(0, lastUserIdx);
    this.sendMessage(last.content, last.attachments);
  };

  private get hasUploadInFlight(): boolean {
    return this.attachments.some((a) => a.status === 'uploading');
  }

  private get hasReadyAttachments(): boolean {
    return this.attachments.some((a) => a.status === 'ready');
  }

  private get canSend(): boolean {
    if (this.hasUploadInFlight) return false;
    return this.input.trim().length > 0 || this.hasReadyAttachments;
  }

  private updateAttachment = (localId: string, patch: Partial<Attachment>) => {
    this.attachments = this.attachments.map((a) => (a.localId === localId ? { ...a, ...patch } : a));
  };

  private onPickFile = () => {
    if (this.attachments.length >= MAX_ATTACHMENTS) {
      this.attachmentError = `You can attach up to ${MAX_ATTACHMENTS} files.`;
      return;
    }
    this.attachmentError = null;
    this.fileInputRef?.click();
  };

  private onFilesSelected = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const files = input.files ? Array.from(input.files) : [];
    // Reset so re-picking the same file after removal still fires change.
    input.value = '';
    for (const file of files) {
      if (this.attachments.length >= MAX_ATTACHMENTS) {
        this.attachmentError = `You can attach up to ${MAX_ATTACHMENTS} files.`;
        break;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        this.attachmentError = `"${file.name}" exceeds the ${Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024)}MB limit.`;
        continue;
      }
      void this.startUpload(file);
    }
  };

  private startUpload = async (file: File) => {
    const localId = typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `att_${Date.now()}_${Math.round(performance?.now?.() ?? 0)}`;
    const abortController = new AbortController();
    this.attachments = [
      ...this.attachments,
      { localId, file, status: 'uploading', progress: 0, abortController },
    ];

    if (!this.conversationId) {
      this.updateAttachment(localId, { status: 'error', error: 'No conversation.', abortController: undefined });
      return;
    }

    try {
      const result = await this.client.uploadFile(file, {
        conversation_id: this.conversationId,
        signal: abortController.signal,
        onProgress: (fraction) => this.updateAttachment(localId, { progress: fraction }),
      });
      this.updateAttachment(localId, {
        status: 'ready',
        progress: 1,
        messageId: result.message_id,
        abortController: undefined,
      });
    } catch (error) {
      const isAbort =
        abortController.signal.aborted ||
        (error instanceof DOMException && error.name === 'AbortError');
      if (isAbort) {
        this.attachments = this.attachments.filter((a) => a.localId !== localId);
        return;
      }
      const message = error instanceof Error ? error.message : 'Upload failed.';
      this.updateAttachment(localId, { status: 'error', error: message, abortController: undefined });
    }
  };

  private removeAttachment = async (localId: string) => {
    const attachment = this.attachments.find((a) => a.localId === localId);
    if (!attachment) return;
    if (attachment.status === 'uploading' && attachment.abortController) {
      // startUpload's catch block removes the entry when the abort fires.
      attachment.abortController.abort();
      return;
    }
    this.attachments = this.attachments.filter((a) => a.localId !== localId);
    if (this.attachmentError) this.attachmentError = null;
    if (attachment.messageId !== undefined) {
      try {
        await this.client.deleteUpload(attachment.messageId);
      } catch {
        // Storage sweep will collect it; no need to surface to the user.
      }
    }
  };

  private upsertAiMessage = (content: string) => {
    const last = this.messages[this.messages.length - 1];
    if (last?.role === 'ai') {
      this.messages = [...this.messages.slice(0, -1), { role: 'ai', content }];
    } else {
      this.messages = [...this.messages, { role: 'ai', content }];
    }
  };

  private sendMessage = async (message: string, attachments?: MessageAttachment[]) => {
    this.abortController = new AbortController();
    const controller = this.abortController;
    const reveal = new StreamReveal({
      signal: controller.signal,
      charDelayMs: this.revealDelayMs,
      onUpdate: (text) => {
        if (this.isLoading) this.isLoading = false;
        this.upsertAiMessage(marked.parse(text, { async: false }) as string);
        this.scrollToBottom();
      },
    });
    try {
      this.isLoading = true;
      this.isStreaming = true;
      const userMsg: Message = { content: message, role: 'user' };
      if (attachments && attachments.length > 0) userMsg.attachments = attachments;
      this.messages = [...this.messages, userMsg];
      this.scrollToBottom();
      this.messageSent.emit({ text: message });

      const messages = this.messages.map((m) => ({
        role: (m.role === 'ai' ? 'assistant' : m.role) as 'user' | 'assistant',
        content: m.content,
      }));

      let quickReplies: string[] = [];
      await this.client.chatStream({
        messages,
        meta: this.effectiveMeta,
        conversation_id: this.conversationId ?? undefined,
        signal: controller.signal,
        onChunk: (chunk) => reveal.feed(chunk),
        onComplete: () => reveal.complete(),
        // Only a conversation the server keeps can have them.
        ...(this.conversationId ? { onQuickReplies: (replies: string[]) => { quickReplies = replies; } } : {}),
      });
      await reveal.done;
      // Put on the reply once it is all shown, so the buttons never appear
      // under half a sentence.
      const reply = this.messages[this.messages.length - 1];
      if (quickReplies.length && reply?.role === 'ai') {
        this.messages = [...this.messages.slice(0, -1), { ...reply, quickReplies }];
        this.scrollToBottom();
      }
      this.announcement = reveal.text;
      this.persistMessages(this.messages);
      this.messageReceived.emit({ text: reveal.text });
    } catch (error) {
      reveal.abort();
      const isAbort =
        controller.signal.aborted ||
        (error instanceof DOMException && error.name === 'AbortError');
      if (!isAbort) {
        const last = this.messages[this.messages.length - 1];
        if (last?.role === 'ai') {
          this.messages = this.messages.slice(0, -1);
        }
        this.messages = [...this.messages, { role: 'ai', content: 'Something went wrong.', isError: true }];
        this.announcement = 'Something went wrong.';
        this.scrollToBottom();
        const errMessage = error instanceof Error ? error.message : 'Unknown error';
        this.errorOccurred.emit({ message: errMessage });
      }
    } finally {
      this.isLoading = false;
      this.isStreaming = false;
      this.abortController = null;
    }
  };

  private onSubmit = (e: Event) => {
    e.preventDefault();
    if (this.isStreaming && this.abortController) {
      this.abortController.abort();
      return;
    }
    if (!this.canSend) return;
    const message = this.input.trim();
    // Snapshot ready attachments for display in the user's bubble. Server-
    // side they already exist as their own inbound rows under this
    // conversation, so the AI has them regardless — this is purely so the
    // user sees a receipt of what they sent alongside their text.
    const readyAttachments: MessageAttachment[] = this.attachments
      .filter((a) => a.status === 'ready')
      .map((a) => ({ name: a.file.name, kind: attachmentKindFromMime(a.file.type) }));
    if (!message && readyAttachments.length === 0) return;
    this.input = '';
    this.attachments = [];
    this.attachmentError = null;
    this.sendMessage(message, readyAttachments.length > 0 ? readyAttachments : undefined);
  };

  private stopStreaming = () => {
    if (this.abortController) this.abortController.abort();
  };

  private startChatWithSuggestion = (suggestion: string) => {
    this.input = suggestion;
    this.onSubmit(new window.Event('submit'));
  };

  private get displayName(): string {
    return this.botName ?? this.fetchedName ?? 'AI Assistant';
  }

  private get displayAvatar(): string | null {
    return this.avatarUrl ?? this.fetchedAvatar ?? null;
  }

  render() {
    const isStopMode = this.isStreaming && !this.canSend;
    const attachDisabled = this.attachments.length >= MAX_ATTACHMENTS;
    const attachEnabled = hasAttachableType(this.allowedMediaTypes);
    const acceptString = attachmentAcceptFor(this.allowedMediaTypes);
    const inputForm = (
      <div>
        {this.attachments.length > 0 && (
          <div class="flex flex-wrap gap-2 mb-2">
            {this.attachments.map((att) => (
              <div
                key={att.localId}
                class={cn(
                  'inline-flex items-center gap-2 rounded-md border bg-muted/40 pl-2 pr-1 py-1 text-xs max-w-[220px]',
                  att.status === 'error' && 'border-destructive/40 bg-destructive/10',
                )}
              >
                <span class="truncate max-w-[140px]" title={att.file.name}>{att.file.name}</span>
                {att.status === 'uploading' && (
                  <span class="text-muted-foreground shrink-0">{Math.round(att.progress * 100)}%</span>
                )}
                {att.status === 'error' && (
                  <span class="text-destructive shrink-0" title={att.error ?? 'Upload failed'}>Failed</span>
                )}
                <button
                  type="button"
                  onClick={() => this.removeAttachment(att.localId)}
                  aria-label={`Remove ${att.file.name}`}
                  class="h-4 w-4 flex items-center justify-center rounded-sm text-muted-foreground hover:bg-background/70 hover:text-foreground shrink-0"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}
        {this.attachmentError && (
          <p class="text-xs text-destructive mb-2" role="alert">{this.attachmentError}</p>
        )}
        <form
          onSubmit={this.onSubmit}
          class="w-full relative rounded-lg border bg-background transition-shadow focus-within:ring-2 focus-within:ring-ring/40"
        >
          {attachEnabled && (
            <input
              type="file"
              ref={el => (this.fileInputRef = el ?? null)}
              multiple
              accept={acceptString}
              onChange={this.onFilesSelected}
              class="hidden"
              aria-hidden="true"
              tabindex={-1}
            />
          )}
          {attachEnabled && (
          <Button
            type="button"
            variant="ghost"
            disabled={attachDisabled}
            onClick={this.onPickFile}
            aria-label="Attach files"
            class="absolute left-2 top-1/2 -translate-y-1/2 h-9 w-9 p-0 rounded-full transition-colors"
          >
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.8" stroke="currentColor" class="size-4">
              <path stroke-linecap="round" stroke-linejoin="round" d="m18.375 12.739-7.693 7.693a4.5 4.5 0 0 1-6.364-6.364l10.94-10.94A3 3 0 1 1 19.5 7.372L8.552 18.32m.009-.01-.01.01m5.699-9.941-7.81 7.81a1.5 1.5 0 0 0 2.112 2.13" />
            </svg>
          </Button>
          )}
          <Input
            ref={el => (this.inputRef = el ?? null)}
            value={this.input}
            onInput={e => (this.input = (e.target as HTMLTextAreaElement).value)}
            placeholder="Type your message here..."
            class={cn(
              'max-h-12 pr-14 py-3 focus-visible:outline-none focus-visible:ring-0 disabled:cursor-not-allowed disabled:opacity-50 w-full flex items-center h-16 min-h-12 resize-none rounded-lg border-0 focus:outline-0',
              attachEnabled ? 'pl-12' : 'pl-4',
            )}
          />
          <Button
            variant={!this.canSend && !this.isStreaming ? 'ghost' : 'default'}
            disabled={!this.canSend && !this.isStreaming}
            type={isStopMode ? 'button' : 'submit'}
            onClick={isStopMode ? this.stopStreaming : undefined}
            aria-label={isStopMode ? 'Stop generating' : 'Send message'}
            class="absolute right-2 top-1/2 -translate-y-1/2 h-9 w-9 p-0 rounded-full transition-colors"
          >
            {isStopMode ? (
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" class="size-4">
                <rect x="6" y="6" width="12" height="12" rx="1.5" />
              </svg>
            ) : (
              <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.8" stroke="currentColor" class="size-4">
                <path stroke-linecap="round" stroke-linejoin="round" d="M6 12 3.269 3.125A59.769 59.769 0 0 1 21.485 12 59.768 59.768 0 0 1 3.27 20.875L5.999 12Zm0 0h7.5" />
              </svg>
            )}
          </Button>
        </form>
      </div>
    );

    return (
      <Host data-theme={cn(this.activeTheme === 'dark' && 'dark')}>
        <div class={this.inline ? 'h-full w-full' : `fixed ${chatConfig.positions[this.position]} z-50`}>
          <div
            ref={el => (this.panelRef = el ?? null)}
            aria-hidden={this.isOpen ? 'false' : 'true'}
            // Closed, the panel is invisible (opacity 0, no pointer events) but
            // its close button, input and footer link were still in the tab
            // order and the accessibility tree - a hidden element with
            // focusable children, which is what Lighthouse and screen readers
            // both flag. `inert` takes the whole subtree out of both until it
            // opens; aria-hidden stays for browsers that predate it.
            inert={!this.isOpen}
            class={this.inline ? 'relative flex flex-col h-full w-full bg-background overflow-hidden' : cn(
              'flex flex-col bg-background border sm:rounded-lg shadow-md overflow-hidden transition-all duration-500 ease-out sm:absolute sm:w-[90vw] sm:h-[80vh] fixed inset-0 w-full sm:inset-auto',
              chatConfig.chatPositions[this.position],
              chatConfig.dimensions['md'],
              this.isOpen ? chatConfig.states.open : chatConfig.states.closed,
            )}
          >
            <ChatHeader
              botName={this.displayName}
              avatarUrl={this.displayAvatar}
              onClose={this.inline ? undefined : this.toggleChat}
              onReset={this.messages.length > 0 ? this.requestReset : undefined}
            />
            <div class="sr-only" aria-live="polite" aria-atomic="true">{this.announcement}</div>
            {this.messages.length ? (
              <div class="flex flex-col flex-1 min-h-0 relative">
                <div class="flex flex-col w-full flex-1 min-h-0 p-4 gap-6 overflow-y-auto overscroll-contain" ref={elm => (this.messagesRef = elm ?? null)} onScroll={this.handleScroll}>
                  {this.messages.map((message, idx) => (
                    <ChatBubble message={message} onRetry={idx === this.messages.length - 1 ? this.retryLastMessage : undefined} />
                  ))}
                  {/* The latest reply's only: an older one's times are no longer the question. */}
                  {!this.isStreaming && (this.messages[this.messages.length - 1]?.quickReplies?.length ?? 0) > 0 && (
                    <div class="flex flex-wrap gap-2 -mt-3 pl-10" role="group" aria-label="Quick replies">
                      {this.messages[this.messages.length - 1].quickReplies!.map((reply) => (
                        <Button
                          variant="outline"
                          key={reply}
                          onClick={() => this.startChatWithSuggestion(reply)}
                          class="rounded-full px-3 h-8 text-sm border-border bg-accent/40 hover:bg-accent transition-colors"
                        >
                          {reply}
                        </Button>
                      ))}
                    </div>
                  )}
                  {this.isLoading && (
                    <ChatBubble
                      message={{
                        content: '',
                        role: 'ai',
                      }}
                      isLoading
                      avatar={{ src: this.displayAvatar, alt: this.displayName }}
                    />
                  )}
                </div>
                {this.isScrollable && !this.isAtBottom && !this.isStreaming && (
                  <div class="absolute bottom-25 left-1/2 transform -translate-x-1/2 z-99">
                    <Button variant="default" onClick={this.scrollToBottom} class="rounded-full h-7.5 w-7.5 p-1 border border-border flex justify-center items-center">
                      <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="size-3">
                        <path stroke-linecap="round" stroke-linejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" />
                      </svg>
                    </Button>
                  </div>
                )}
                <div
                  class="px-4 py-4 shrink-0"
                  style={{ paddingBottom: 'max(var(--ct-kb-inset, 0px), env(safe-area-inset-bottom), 1rem)' }}
                >
                  {inputForm}
                </div>
                <ChatFooter hideBranding={this.hideBranding} />
              </div>
            ) : this.isPreChatBlocking ? (
              <div class="flex flex-col flex-1 min-h-0">
                <form
                  onSubmit={this.submitPreChat}
                  class="flex-1 min-h-0 flex flex-col items-stretch justify-start gap-4 px-4 pt-8 pb-4 overflow-y-auto overscroll-contain"
                >
                  <div class="flex flex-col items-center gap-3">
                    <Avatar src={this.displayAvatar} alt={this.displayName} size="lg" />
                    <div class="text-center space-y-1">
                      <h4 class="text-[16px] font-semibold">{this.welcomeMessage}</h4>
                      <p class="text-sm text-muted-foreground">
                        {this.welcomeSubtitle ?? 'Tell us a bit about you to get started.'}
                      </p>
                    </div>
                  </div>
                  <div class="flex flex-col gap-3">
                    {this.preChatFields.map((field) => {
                      const error = this.preChatFieldErrors[field.name];
                      const input = (
                        <Input
                          type={field.type}
                          name={field.name}
                          value={this.preChatValues[field.name] ?? ''}
                          required={field.required}
                          aria-invalid={error ? 'true' : undefined}
                          disabled={this.preChatSubmitting}
                          autoComplete={field.type === 'tel' ? 'tel-national' : field.type === 'email' ? 'email' : field.name === 'name' ? 'name' : undefined}
                          onInput={(e: Event) =>
                            this.updatePreChatField(field.name, (e.target as HTMLInputElement).value)
                          }
                          class={cn(
                            'h-10 min-h-0 px-3 py-2 rounded-md border bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50',
                            error && 'border-destructive',
                          )}
                        />
                      );
                      return (
                        <label key={field.name} class="flex flex-col gap-1 text-sm">
                          <span class="font-medium">
                            {field.label}
                            {field.required && <span class="text-destructive ml-1" aria-hidden="true">*</span>}
                          </span>
                          {field.type === 'tel' ? (
                            <div class="flex gap-2">
                              <select
                                aria-label="Country"
                                disabled={this.preChatSubmitting}
                                onChange={(e: Event) => {
                                  this.phoneCountry = (e.target as HTMLSelectElement).value || undefined;
                                  this.updatePreChatField(field.name, this.preChatValues[field.name] ?? '');
                                }}
                                class="h-10 w-[5.75rem] shrink-0 rounded-md border bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                              >
                                {!this.phoneCountry && <option value="" selected>Country</option>}
                                {this.phoneCountries.map((c) => (
                                  <option key={c.code} value={c.code} selected={c.code === this.phoneCountry}>
                                    {`${c.flag} ${c.name} +${c.dial}`}
                                  </option>
                                ))}
                              </select>
                              {input}
                            </div>
                          ) : input}
                          {error && <span class="text-xs text-destructive" role="alert">{error}</span>}
                        </label>
                      );
                    })}
                    {this.preChatError && (
                      <p class="text-sm text-destructive" role="alert">{this.preChatError}</p>
                    )}
                  </div>
                  <Button type="submit" variant="default" class="self-stretch h-10 rounded-md" disabled={this.preChatSubmitting}>
                    {this.preChatSubmitting ? 'One moment…' : 'Continue'}
                  </Button>
                </form>
                <ChatFooter hideBranding={this.hideBranding} />
              </div>
            ) : (
              <div class="flex flex-col flex-1 min-h-0">
                <div class="flex-1 min-h-0 flex flex-col items-center justify-start gap-5 px-4 pt-10 pb-4 overflow-y-auto overscroll-contain">
                  <Avatar src={this.displayAvatar} alt={this.displayName} size="lg" />
                  <div class="text-center space-y-1">
                    <h4 class="text-[16px] font-semibold">{this.welcomeMessage}</h4>
                    <p class="text-sm text-muted-foreground">
                      {this.welcomeSubtitle ?? (this.chatSuggestions.length > 0 ? 'Ask me anything or try a suggestion below.' : 'Ask me anything to get started.')}
                    </p>
                  </div>
                  {this.chatSuggestions.length > 0 && (
                    <div class="w-full overflow-x-auto scroll-hidden">
                      <div class="flex items-center justify-start gap-2 sm:gap-3 whitespace-nowrap">
                        {this.chatSuggestions.map((suggestion, index) => (
                          <Button
                            variant="outline"
                            key={index}
                            onClick={() => this.startChatWithSuggestion(suggestion)}
                            class="rounded-full px-4 border-border bg-accent/40 hover:bg-accent hover:-translate-y-0.5 transition-all duration-200"
                          >
                            {suggestion}
                          </Button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
                <div
                  class="px-4 pb-4 shrink-0"
                  style={{ paddingBottom: 'max(var(--ct-kb-inset, 0px), env(safe-area-inset-bottom), 1rem)' }}
                >
                  {inputForm}
                </div>
                <ChatFooter hideBranding={this.hideBranding} />
              </div>
            )}
            {this.confirmingReset && (
              <div
                class="ct-confirm-overlay"
                role="dialog"
                aria-modal="true"
                aria-labelledby="ct-confirm-title"
                onClick={this.cancelReset}
              >
                <div class="ct-confirm-dialog" onClick={(e: MouseEvent) => e.stopPropagation()}>
                  <h4 id="ct-confirm-title" class="ct-confirm-title">Start a new conversation?</h4>
                  <p class="ct-confirm-desc">Your current messages will be cleared.</p>
                  <div class="ct-confirm-actions">
                    <Button variant="outline" onClick={this.cancelReset}>Cancel</Button>
                    <Button variant="default" onClick={this.confirmReset}>New chat</Button>
                  </div>
                </div>
              </div>
            )}
          </div>
          {/* The pulse lives on a wrapper: the button clips its overflow, and
              the ring is a pseudo-element outside it animating transform and
              opacity only - a box-shadow keyframe on the button itself ran on
              the main thread every frame. */}
          {!this.inline && (
          <div
            class={cn(
              'relative rounded-full',
              !this.hasOpenedOnce && !this.isOpen && 'ct-fab-pulse',
              this.isOpen ? 'hidden! sm:flex!' : 'flex',
            )}
          >
          <Button
            variant="default"
            onClick={this.toggleChat}
            class="relative w-14 h-14 p-0 rounded-full overflow-hidden flex items-center justify-center text-message-icon transition-transform duration-200 hover:scale-105 active:scale-95"
            aria-label={this.isOpen ? 'Close chat' : 'Open chat'}
          >
            {this.isOpen ? (
              <X className="h-6 w-6" />
            ) : (
              <div class="relative w-full h-full flex items-center justify-center">
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" class="h-6! w-8!">
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M2.25 12.76c0 1.6 1.123 2.994 2.707 3.227 1.068.157 2.148.279 3.238.364.466.037.893.281 1.153.671L12 21l2.652-3.978c.26-.39.687-.634 1.153-.67 1.09-.086 2.17-.208 3.238-.365 1.584-.233 2.707-1.626 2.707-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0 0 12 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.018Z"
                  />
                </svg>
                {this.displayAvatar && (
                  <img
                    src={this.displayAvatar}
                    alt={this.displayName}
                    onLoad={() => (this.fabAvatarLoaded = true)}
                    class={cn(
                      'absolute inset-0 h-full w-full object-cover transition-opacity duration-500',
                      this.fabAvatarLoaded ? 'opacity-100' : 'opacity-0',
                    )}
                  />
                )}
              </div>
            )}
          </Button>
          </div>
          )}
        </div>
      </Host>
    );
  }
}
