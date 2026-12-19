import { vi } from "vite-plus/test";

/** A microphone track that remembers whether it was let go. */
export class FakeTrack {
  stopped = false;
  onended: (() => void) | null = null;
  stop() {
    this.stopped = true;
  }
  /** The device ends it by itself (unplugged, a phone call). */
  end() {
    this.onended?.();
  }
}

export class FakeStream {
  tracks = [new FakeTrack()];
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks;
  }
  get released() {
    return this.tracks.every((t) => t.stopped);
  }
}

/** A stand-in for `MediaRecorder`. `produces` is the type it reports after recording, which a browser may change. */
export class FakeRecorder {
  static supported = new Set<string>();
  static instances: FakeRecorder[] = [];
  static produces: string | null = null;
  static bytes = 4000;
  static isTypeSupported = (type: string) => FakeRecorder.supported.has(type);

  state: "inactive" | "recording" = "inactive";
  mimeType: string;
  asked: { mimeType?: string; audioBitsPerSecond?: number };
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;

  stream: FakeStream;

  constructor(
    stream: FakeStream,
    options: { mimeType?: string; audioBitsPerSecond?: number } = {},
  ) {
    this.stream = stream;
    this.asked = options;
    this.mimeType = FakeRecorder.produces ?? options.mimeType ?? "";
    FakeRecorder.instances.push(this);
  }
  start() {
    this.state = "recording";
  }
  stop() {
    if (this.state === "inactive") return;
    this.state = "inactive";
    const { ondataavailable, onstop } = this;
    queueMicrotask(() => {
      ondataavailable?.({ data: new Blob([new Uint8Array(FakeRecorder.bytes)]) });
      onstop?.();
    });
  }
  /** The browser stops it by itself (every track ended): data, then stop, with nobody having asked. */
  stopBySelf() {
    this.stop();
  }
}

export type FakeMedia = {
  getUserMedia: ReturnType<typeof vi.fn>;
  streams: FakeStream[];
  /** Answers a getUserMedia that was left waiting. */
  answer: (stream?: FakeStream) => FakeStream;
  refuse: (name: string) => void;
};

/**
 * Installs the fake recorder and microphone. `supported` lists the types `isTypeSupported` says yes to;
 * with `hold`, getUserMedia waits until `answer` or `refuse` (a permission prompt still open).
 */
export function installFakeMedia({
  supported = ["audio/mp4"],
  hold = false,
  deny,
}: { supported?: string[]; hold?: boolean; deny?: string } = {}): FakeMedia {
  FakeRecorder.supported = new Set(supported);
  FakeRecorder.instances = [];
  FakeRecorder.produces = null;
  FakeRecorder.bytes = 4000;
  const streams: FakeStream[] = [];
  let release: { ok: (s: FakeStream) => void; no: (e: Error) => void } | null = null;
  const getUserMedia = vi.fn(
    () =>
      new Promise<FakeStream>((resolve, reject) => {
        if (deny) {
          reject(Object.assign(new Error("denied"), { name: deny }));
          return;
        }
        if (hold) {
          release = { ok: resolve, no: reject };
          return;
        }
        const stream = new FakeStream();
        streams.push(stream);
        resolve(stream);
      }),
  );
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  Object.defineProperty(navigator, "mediaDevices", {
    value: { getUserMedia },
    configurable: true,
  });
  return {
    getUserMedia,
    streams,
    answer: (stream = new FakeStream()) => {
      streams.push(stream);
      release?.ok(stream);
      return stream;
    },
    refuse: (name) => release?.no(Object.assign(new Error(name), { name })),
  };
}

export function removeFakeMedia() {
  vi.unstubAllGlobals();
  Object.defineProperty(navigator, "mediaDevices", { value: undefined, configurable: true });
}

/** A stand-in for `AudioContext` that counts how many were opened and closed, and reads a set level. */
export class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  /** The sample value every time-domain read returns (RMS equals it). */
  static amplitude = 0.05;
  static throwOn: "new" | "source" | null = null;

  state: "running" | "suspended" | "closed" = "running";
  resumed = 0;
  connectedToSpeakers = false;
  destination = {};

  constructor() {
    if (FakeAudioContext.throwOn === "new") throw new Error("no audio");
    FakeAudioContext.instances.push(this);
  }
  createMediaStreamSource() {
    if (FakeAudioContext.throwOn === "source") throw new Error("no source");
    return { connect: () => {}, disconnect: () => {} };
  }
  createAnalyser() {
    return {
      fftSize: 0,
      getFloatTimeDomainData: (buffer: Float32Array) => buffer.fill(FakeAudioContext.amplitude),
    };
  }
  resume() {
    this.resumed += 1;
    this.state = "running";
    return Promise.resolve();
  }
  close() {
    this.state = "closed";
    return Promise.resolve();
  }
  get closed() {
    return this.state === "closed";
  }
}

/** Installs the fake Web Audio. `throwOn` makes the context (or its source) throw, as an old or locked-down browser may. */
export function installFakeAudio({ throwOn = null }: { throwOn?: "new" | "source" | null } = {}) {
  FakeAudioContext.instances = [];
  FakeAudioContext.amplitude = 0.05;
  FakeAudioContext.throwOn = throwOn;
  vi.stubGlobal("AudioContext", FakeAudioContext);
}
