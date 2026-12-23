/**
 * Nibdive's core side for `npm run dev:mock` and tests: it
 * executes nothing. `execute` records the call and answers ok after a short
 * delay, the pill's state and the ink are kept in memory. The pill's and the
 * ink window's events can be emitted by hand (`emit*`), as the core would.
 */
import {
  type AgentInkBridge,
  type AgentInkItem,
  type AgentPillBridge,
  type AgentPillMessages,
  type AgentPillState,
  type AgentVoiceHeard,
  type LocalStoreBridge,
  type ScreenBridge,
  type ScreenToolRequest,
  STORE_KEYS,
} from "./bridge";

export interface FakeScreenAgent {
  screen: ScreenBridge;
  agentPill: AgentPillBridge;
  agentInk: AgentInkBridge;
  /** What the test or the dev page can look at. */
  readonly executed: ScreenToolRequest[];
  readonly states: AgentPillState[];
  readonly stops: { count: number };
  /** Every `previewTargets` call, in order (`null` removes the preview). */
  readonly previews: (Record<string, unknown> | null)[];
  readonly hides: { count: number };
  /** Every `listen` call's `auto`, in order. */
  readonly listens: boolean[];
  /** How often listening was canceled. */
  readonly listenCancels: { count: number };
  /** Sends a meter value to the pill, as the core does while it listens. */
  emitVoiceLevel(level: number): void;
  /** How often the main window opened the pill (`agentPill.open`). */
  readonly opens: { count: number };
  /** The content heights the pill reported with `setState`, in order. */
  readonly heights: (number | undefined)[];
  /** The marks `agentInk.get` answers; `emitInkChanged` tells the ink window. */
  setInk(items: AgentInkItem[]): void;
  /** Queues what the agent said and tells the pill. */
  say(...texts: string[]): void;
  emitInkChanged(): void;
  emitShown(): void;
  /**
   * A Ctrl+Alt+Y / N press as the core sees it: the answer is recorded and
   * only a payload-less signal goes out; the pill pulls the answer.
   */
  emitConfirmKey(yes: boolean): void;
  /** Only the signal, with no recorded answer (another window emitting the event). */
  emitConfirmSignal(): void;
  /** The core has stopped the agent itself (Esc twice, hidden) and only tells the pill. */
  emitStop(): void;
}

/** Marks that show every kind, for the mock dev page. */
export function demoInk(): AgentInkItem[] {
  return [
    { kind: "point", x: 220, y: 160, label: "Hier klicken" },
    { kind: "box", x: 360, y: 120, w: 260, h: 90, label: "Dieser Bereich" },
    { kind: "arrow", x1: 220, y1: 340, x2: 420, y2: 280, label: "Dorthin" },
    { kind: "note", x: 120, y: 420, text: "Speichern mit Strg+S" },
  ];
}

/** What `execute` answers: the core's `LocalToolOutcome`. */
type Outcome = { ok: boolean; code?: string };

export interface FakeScreenAgentOptions {
  /**
   * Posts the answer of a call to the platform, as the core does
   * (`postToolResult`); without it nothing is posted.
   */
  post?: (request: ScreenToolRequest, outcome: Outcome) => Promise<void>;
  /** How long `execute` takes; 0 answers at once. Default 400 ms. */
  executeMs?: number;
  /** What `execute` answers. Default ok. */
  outcome?: (request: ScreenToolRequest) => Outcome;
  ink?: AgentInkItem[];
  /**
   * Where the first-use notice flag lives (`ui.desktop_agent_notice_seen`),
   * as the core keeps it in the local store; default in memory, unread.
   */
  noticeStore?: LocalStoreBridge;
  /**
   * What listening gives (`auto`: as the pill opens). Default: `off` as it
   * opens, `unavailable` when asked (no dictation model).
   */
  listen?: (auto: boolean) => AgentVoiceHeard | Promise<AgentVoiceHeard>;
  /** The microphone's name (`null`: none); default a Realtek one. */
  microphone?: string | null;
}

export function createFakeScreenAgent(options: FakeScreenAgentOptions = {}): FakeScreenAgent {
  const executeMs = options.executeMs ?? 400;
  const executed: ScreenToolRequest[] = [];
  const states: AgentPillState[] = [];
  const stops = { count: 0 };
  const previews: (Record<string, unknown> | null)[] = [];
  const hides = { count: 0 };
  const opens = { count: 0 };
  const listens: boolean[] = [];
  const listenCancels = { count: 0 };
  const voiceLevels = new Set<(level: number) => void>();
  const heights: (number | undefined)[] = [];
  let ink: AgentInkItem[] = options.ink ?? (import.meta.env.MODE === "mock" ? demoInk() : []);
  let says: string[] = [];
  const changed = new Set<() => void>();
  const shown = new Set<() => void>();
  const confirmSignals = new Set<() => void>();
  const stopSignals = new Set<() => void>();
  // The core records the key's answer only while the pill asks (`AgentPill::record_answer`).
  let confirmAnswer: boolean | null = null;
  let pillState: AgentPillState = "input";
  let noticeSeenInMemory = false;
  const noticeStore = options.noticeStore;
  const inkChanged = new Set<() => void>();
  const subscribe = <T>(set: Set<T>, listener: T) => {
    set.add(listener);
    return () => {
      set.delete(listener);
    };
  };
  const emit = (set: Set<() => void>) => {
    for (const listener of [...set]) listener();
  };
  const inkLines = (): AgentPillMessages["ink"] =>
    ink.flatMap((item) => {
      if (item.kind === "target" || item.kind === "target_arrow") return [];
      const text = item.kind === "note" ? item.text : item.label;
      return text === undefined || text === "" ? [] : [{ kind: item.kind, text }];
    });

  return {
    executed,
    states,
    stops,
    previews,
    hides,
    opens,
    listens,
    listenCancels,
    emitVoiceLevel: (level) => {
      for (const listener of voiceLevels) listener(level);
    },
    heights,
    screen: {
      execute: async (request) => {
        executed.push(request);
        if (executeMs > 0) await new Promise((resolve) => setTimeout(resolve, executeMs));
        // A call that needed a yes the person did not give changes nothing.
        const declined = request.confirm !== undefined && !request.confirmed;
        const outcome =
          options.outcome?.(request) ??
          (declined ? { ok: false, code: "not_confirmed" } : { ok: true });
        await options.post?.(request, outcome);
        return outcome;
      },
      stop: async () => {
        stops.count += 1;
      },
    },
    agentPill: {
      setState: async (state, height) => {
        if (state !== pillState) confirmAnswer = null;
        pillState = state;
        states.push(state);
        heights.push(height);
      },
      listen: async (auto) => {
        listens.push(auto);
        return (await options.listen?.(auto)) ?? { kind: auto ? "off" : "unavailable" };
      },
      cancelListening: async () => {
        listenCancels.count += 1;
      },
      microphone: async () =>
        options.microphone === undefined ? "Mikrofon (Realtek Audio)" : options.microphone,
      onVoiceLevel: (listener) => {
        voiceLevels.add(listener);
        return () => voiceLevels.delete(listener);
      },
      open: async () => {
        opens.count += 1;
        pillState = "input";
        emit(shown);
        return true;
      },
      hide: async () => {
        hides.count += 1;
        confirmAnswer = null;
        pillState = "input";
      },
      noticeSeen: async () =>
        noticeStore === undefined
          ? noticeSeenInMemory
          : (await noticeStore.get(STORE_KEYS.desktopAgentNoticeSeen)) === true,
      markNoticeSeen: async () => {
        if (noticeStore === undefined) noticeSeenInMemory = true;
        else await noticeStore.set(STORE_KEYS.desktopAgentNoticeSeen, true);
      },
      messages: async () => {
        const drained = says;
        says = [];
        return { says: drained, ink: inkLines() };
      },
      previewTargets: async (args) => {
        previews.push(args);
      },
      clearInk: async () => {
        ink = [];
        emit(inkChanged);
      },
      onChanged: (listener) => subscribe(changed, listener),
      onShown: (listener) => subscribe(shown, listener),
      onStop: (listener) => subscribe(stopSignals, listener),
      // Like the Tauri bridge: the signal carries nothing, the answer is pulled.
      onConfirmKey: (listener) =>
        subscribe(confirmSignals, () => {
          const answer = pillState === "confirm" ? confirmAnswer : null;
          confirmAnswer = null;
          if (answer !== null) listener(answer);
        }),
    },
    agentInk: {
      get: async () => ({ items: ink }),
      onChanged: (listener) => subscribe(inkChanged, listener),
    },
    setInk: (items) => {
      ink = items;
      emit(inkChanged);
      emit(changed);
    },
    say: (...texts) => {
      says = [...says, ...texts];
      emit(changed);
    },
    emitInkChanged: () => emit(inkChanged),
    emitShown: () => emit(shown),
    emitConfirmKey: (yes) => {
      if (pillState !== "confirm") return;
      confirmAnswer = yes;
      emit(confirmSignals);
    },
    emitConfirmSignal: () => emit(confirmSignals),
    emitStop: () => emit(stopSignals),
  };
}
