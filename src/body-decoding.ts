import * as zlib from "node:zlib";

// biome-ignore lint/suspicious/noBitwiseOperators: byte-size limit reads best as a bit shift
const MAX_DECOMPRESSED_BYTES = 64 << 20;
// biome-ignore lint/suspicious/noBitwiseOperators: byte-size limit reads best as a bit shift
const MIN_DECOMPRESSED_BYTES = 1 << 20;
const MAX_EXPANSION_RATIO = 128;
const C0_CONTROL_LIMIT = "\u0020".charCodeAt(0);
const TAB_CHARACTER = "\t".charCodeAt(0);
const LINE_FEED_CHARACTER = "\n".charCodeAt(0);
const CARRIAGE_RETURN_CHARACTER = "\r".charCodeAt(0);
const CONTENT_ENCODING_HEADER = "content-encoding";
const IDENTITY_ENCODING = "identity";
const UNCLASSIFIED_ENCODING = "unknown";

export type BodySide = "request" | "response";

export type Decompressor = (bytes: Uint8Array, options: { maxOutputLength: number }) => Promise<Uint8Array>;

export type DecoderTable = Readonly<Record<string, Decompressor>>;

const DecoderTable = {
  createDefault(): DecoderTable {
    const decoders: Record<string, Decompressor> = {};
    if (typeof zlib.gunzip === "function") {
      decoders.gzip = CallbackDecompressor.toDecompressor(zlib.gunzip);
    }
    if (typeof zlib.inflate === "function") {
      decoders.deflate = CallbackDecompressor.toDecompressor(zlib.inflate);
    }
    if (typeof zlib.brotliDecompress === "function") {
      decoders.br = CallbackDecompressor.toDecompressor(zlib.brotliDecompress);
    }
    if (typeof zlib.zstdDecompress === "function") {
      decoders.zstd = CallbackDecompressor.toDecompressor(zlib.zstdDecompress);
    }
    return decoders;
  },
};

export interface BodyDecodeFailure {
  encoding: string;
  side: BodySide;
}

export interface DecodedBody {
  text: string;
  failure?: BodyDecodeFailure;
}

const DecodedBody = {
  createFailed(side: BodySide, originalBytes: Uint8Array, encoding: string): DecodedBody {
    let text = "";
    if (side === "response") {
      text = ContentEncodedBodyDecoder.lossyTextDecoder.decode(originalBytes);
    }
    return { text, failure: { encoding, side } };
  },
};

export interface BodyDecoder {
  decode: (input: {
    side: BodySide;
    bytes: Uint8Array;
    headers: Readonly<Record<string, string>>;
  }) => Promise<DecodedBody>;
}

export const BodyDecoder = {
  create(decoders?: DecoderTable): BodyDecoder {
    return new ContentEncodedBodyDecoder(decoders ?? DecoderTable.createDefault());
  },
};

type CallbackDecompressor = (
  bytes: Uint8Array,
  options: { maxOutputLength: number },
  callback: (error: Error | null, result: Uint8Array) => void,
) => void;

const CallbackDecompressor = {
  toDecompressor(decompress: CallbackDecompressor): Decompressor {
    return (bytes, options) =>
      new Promise<Uint8Array>((resolve, reject) => {
        decompress(bytes, options, (error, result) => {
          if (error) {
            reject(error);
            return;
          }
          resolve(result);
        });
      });
  },
};

class ContentEncodedBodyDecoder implements BodyDecoder {
  static readonly strictTextDecoder: TextDecoder = new TextDecoder("utf-8", { fatal: true });
  static readonly lossyTextDecoder: TextDecoder = new TextDecoder();

  private readonly decoders: Map<string, Decompressor>;

  constructor(decoders: DecoderTable) {
    this.decoders = new Map(
      Object.entries(decoders).map(([name, decompressor]): [string, Decompressor] => [
        name.trim().toLowerCase(),
        decompressor,
      ]),
    );
  }

  async decode(input: {
    side: BodySide;
    bytes: Uint8Array;
    headers: Readonly<Record<string, string>>;
  }): Promise<DecodedBody> {
    try {
      if (input.bytes.byteLength === 0) {
        return { text: "" };
      }
      const plainText = this.decodeStrict(input.bytes);
      if (plainText !== undefined && !this.containsDisallowedControl(plainText)) {
        return { text: plainText };
      }
      const encodingTokens = this.parseEncodingTokens(
        this.findHeaderValue(input.headers, CONTENT_ENCODING_HEADER),
      );
      if (encodingTokens.length === 0) {
        return { text: ContentEncodedBodyDecoder.lossyTextDecoder.decode(input.bytes) };
      }
      return await this.decodeEncodedBody(input, encodingTokens.toReversed(), input.bytes, "");
    } catch {
      return DecodedBody.createFailed(input.side, input.bytes, UNCLASSIFIED_ENCODING);
    }
  }

  private async decodeEncodedBody(
    input: { side: BodySide; bytes: Uint8Array },
    remainingTokens: readonly string[],
    currentBytes: Uint8Array,
    lastExecutedToken: string,
  ): Promise<DecodedBody> {
    const [token, ...rest] = remainingTokens;
    if (token === undefined) {
      const decodedText = this.decodeStrict(currentBytes);
      if (decodedText === undefined) {
        return DecodedBody.createFailed(input.side, input.bytes, lastExecutedToken);
      }
      return { text: decodedText };
    }
    const decompressor = this.decoders.get(token);
    if (decompressor === undefined) {
      return DecodedBody.createFailed(input.side, input.bytes, token);
    }
    const maxOutputLength = this.computeMaxOutputLength(currentBytes);
    let decompressed: Uint8Array;
    try {
      decompressed = await decompressor(currentBytes, { maxOutputLength });
    } catch {
      return DecodedBody.createFailed(input.side, input.bytes, token);
    }
    if (decompressed.byteLength > maxOutputLength) {
      return DecodedBody.createFailed(input.side, input.bytes, token);
    }
    return this.decodeEncodedBody(input, rest, decompressed, token);
  }

  private decodeStrict(bytes: Uint8Array): string | undefined {
    try {
      return ContentEncodedBodyDecoder.strictTextDecoder.decode(bytes);
    } catch {
      return undefined;
    }
  }

  private containsDisallowedControl(text: string): boolean {
    for (let index = 0; index < text.length; index += 1) {
      const codeUnit = text.charCodeAt(index);
      if (
        codeUnit < C0_CONTROL_LIMIT &&
        codeUnit !== TAB_CHARACTER &&
        codeUnit !== LINE_FEED_CHARACTER &&
        codeUnit !== CARRIAGE_RETURN_CHARACTER
      ) {
        return true;
      }
    }
    return false;
  }

  private findHeaderValue(headers: Readonly<Record<string, string>>, soughtName: string): string | undefined {
    const normalizedSoughtName = soughtName.trim().toLowerCase();
    for (const [name, value] of Object.entries(headers)) {
      if (name.trim().toLowerCase() === normalizedSoughtName) {
        return value;
      }
    }
    return undefined;
  }

  private parseEncodingTokens(headerValue: string | undefined): string[] {
    return (headerValue ?? "")
      .split(",")
      .map((rawToken) => rawToken.trim().toLowerCase())
      .filter((token) => token.length > 0 && token !== IDENTITY_ENCODING);
  }

  private computeMaxOutputLength(currentBytes: Uint8Array): number {
    const scaledLimit = currentBytes.byteLength * MAX_EXPANSION_RATIO;
    const flooredLimit = Math.max(MIN_DECOMPRESSED_BYTES, scaledLimit);
    return Math.min(MAX_DECOMPRESSED_BYTES, flooredLimit);
  }
}
