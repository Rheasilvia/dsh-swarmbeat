export interface StreamControl {
  enqueue(chunk: string): void
  close(): void
}

export function makeStream(): {
  readonly stream: ReadableStream<Uint8Array>
  readonly control: StreamControl
} {
  const encoder = new TextEncoder()
  let inner: ReadableStreamDefaultController<Uint8Array> | null = null
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      inner = controller
    },
  })
  return {
    stream,
    control: {
      enqueue(chunk) {
        inner?.enqueue(encoder.encode(chunk))
      },
      close() {
        inner?.close()
      },
    },
  }
}
