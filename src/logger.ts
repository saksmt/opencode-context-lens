export interface Logger {
  debug: (message: string) => void;
  info: (message: string) => void;
  warn: (message: string) => void;
  error: (message: string) => void;
}

class ConsoleLogger implements Logger {
  debug(message: string): void {
    // biome-ignore lint/suspicious/noConsole: the logger is the single console boundary
    console.debug(message);
  }

  info(message: string): void {
    // biome-ignore lint/suspicious/noConsole: the logger is the single console boundary
    console.info(message);
  }

  warn(message: string): void {
    // biome-ignore lint/suspicious/noConsole: the logger is the single console boundary
    console.warn(message);
  }

  error(message: string): void {
    // biome-ignore lint/suspicious/noConsole: the logger is the single console boundary
    console.error(message);
  }
}

export const Logger = {
  create(): Logger {
    return new ConsoleLogger();
  },
};
