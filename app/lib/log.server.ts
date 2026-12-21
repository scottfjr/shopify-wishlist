type LogContext = Record<string, unknown>;

function write(level: "info" | "error", message: string, context: LogContext) {
  const line = JSON.stringify({
    level,
    message,
    ...context,
    at: new Date().toISOString(),
  });
  if (level === "error") {
    console.error(line);
  } else {
    console.log(line);
  }
}

export function logInfo(message: string, context: LogContext = {}) {
  write("info", message, context);
}

export function logError(message: string, context: LogContext = {}) {
  write("error", message, context);
}
