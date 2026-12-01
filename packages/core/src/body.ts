/**
 * A request's body, read only as far as `max` bytes: `null` when it is longer. Counted as it
 * arrives, so a body that doesn't say how long it is can't be made to be held whole.
 */
export async function boundedBytes(request: Request, max: number): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get('content-length') ?? Number.NaN)
  if (Number.isFinite(declared) && declared > max) return null
  const chunks: Uint8Array[] = []
  let read = 0
  const reader = request.body?.getReader()
  for (;;) {
    const next = await reader?.read()
    if (!next || next.done) break
    read += next.value.byteLength
    if (read > max) {
      await reader!.cancel()
      return null
    }
    chunks.push(next.value)
  }
  return Buffer.concat(chunks)
}

/** A small JSON object from a request's body: `null` when it's too long or isn't one. */
export async function boundedJson(
  request: Request,
  max: number,
): Promise<Record<string, unknown> | null> {
  const bytes = await boundedBytes(request, max)
  if (bytes === null) return null
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes))
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}
