export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Record<string, unknown>;
export interface Logger {
    debug(event: string, fields?: LogFields): void;
    info(event: string, fields?: LogFields): void;
    warn(event: string, fields?: LogFields): void;
    error(event: string, fields?: LogFields): void;
    /** A logger that adds `fields` to every record, e.g. a delivery id. */
    child(fields: LogFields): Logger;
}
export interface LoggerOptions {
    level?: LogLevel | "silent";
    /** "json" (one object per line, for log platforms) or "pretty" (for a terminal). Default: pretty in a TTY, otherwise json. */
    format?: "json" | "pretty";
    /** Where lines go. Default: console. Plug in pino, winston, Datadog etc. here. */
    sink?: (line: string, level: LogLevel) => void;
    base?: LogFields;
}
export declare function maskEmail(email: string): string;
export declare function maskPhone(phone: string): string;
/** Returns a copy of `value` that is safe to log. */
export declare function redact(value: unknown, key?: string, depth?: number): unknown;
export declare function createLogger(opts?: LoggerOptions): Logger;
export declare const noopLogger: Logger;
/** Reads LOG_LEVEL (debug|info|warn|error|silent) and LOG_FORMAT (json|pretty). */
export declare function loggerFromEnv(env?: Record<string, string | undefined>, base?: LogFields): Logger;
