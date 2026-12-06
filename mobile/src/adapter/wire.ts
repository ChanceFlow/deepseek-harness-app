/**
 * Small fail-loud decoders for the JSON this adapter reads.
 *
 * The dsh wire is untyped at the transport edge. Each helper throws a
 * {@link WireDecodeError} naming the missing or mistyped field, so a host
 * contract change surfaces at the exact field instead of becoming a silent
 * default. These are deliberately hand-written: no codegen, no schema runtime.
 *
 * A helper takes the object key it reads and an optional field path for the
 * error, because a nested read (`ready.host.home`) reports the full path while
 * indexing only the final key.
 */

/** A decoded JSON object. */
export type JsonRecord = Record<string, unknown>

/** One required-field decode failure. */
export class WireDecodeError extends Error {
  /** The field path that failed, e.g. `value.namespaces[0].revision`. */
  readonly field: string

  /**
   * @param field - the failing field path.
   * @param detail - the observed value or type, for the log.
   */
  constructor(field: string, detail: string) {
    super(`dsh wire: "${field}" ${detail}`)
    this.name = 'WireDecodeError'
    this.field = field
  }
}

/**
 * Narrow one unknown JSON value to a plain object.
 *
 * @param value - the unknown value.
 * @returns the record, or null when it is not a non-array object.
 */
export function asRecord(value: unknown): JsonRecord | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : null
}

/**
 * Require one object-valued field.
 *
 * @param record - the containing object.
 * @param field - the object key to read.
 * @param label - the field path used in the error; defaults to `field`.
 * @returns the object value.
 * @throws {WireDecodeError} when the field is absent or not an object.
 */
export function requireRecord(record: JsonRecord, field: string, label: string = field): JsonRecord {
  const value = asRecord(record[field])
  if (value === null) throw new WireDecodeError(label, 'is missing or not an object')
  return value
}

/**
 * Require a standalone value to be an object.
 *
 * @param value - the unknown value.
 * @param field - the field path, used in the error.
 * @returns the object value.
 * @throws {WireDecodeError} when the value is not an object.
 */
export function requireObject(value: unknown, field: string): JsonRecord {
  const record = asRecord(value)
  if (record === null) throw new WireDecodeError(field, 'is missing or not an object')
  return record
}

/**
 * Require one non-empty string field.
 *
 * @param record - the containing object.
 * @param field - the object key to read.
 * @param label - the field path used in the error; defaults to `field`.
 * @returns the string.
 * @throws {WireDecodeError} when the field is absent, not a string, or empty.
 */
export function requireString(record: JsonRecord, field: string, label: string = field): string {
  const value = record[field]
  if (typeof value !== 'string' || value === '') {
    throw new WireDecodeError(label, 'is missing or not a non-empty string')
  }
  return value
}

/**
 * Read one optional string field.
 *
 * @param record - the containing object.
 * @param field - the field name.
 * @returns the string, or null when absent or not a string.
 */
export function optionalString(record: JsonRecord, field: string): string | null {
  const value = record[field]
  return typeof value === 'string' ? value : null
}

/**
 * Require one boolean field.
 *
 * @param record - the containing object.
 * @param field - the object key to read.
 * @param label - the field path used in the error; defaults to `field`.
 * @returns the boolean.
 * @throws {WireDecodeError} when the field is absent or not a boolean.
 */
export function requireBoolean(record: JsonRecord, field: string, label: string = field): boolean {
  const value = record[field]
  if (typeof value !== 'boolean') throw new WireDecodeError(label, 'is missing or not a boolean')
  return value
}

/**
 * Read one optional boolean field.
 *
 * @param record - the containing object.
 * @param field - the field name.
 * @returns the boolean, or null when absent or not a boolean.
 */
export function optionalBoolean(record: JsonRecord, field: string): boolean | null {
  const value = record[field]
  return typeof value === 'boolean' ? value : null
}

/**
 * Require one finite number field (Session times and revisions are milliseconds/ordinals).
 *
 * @param record - the containing object.
 * @param field - the object key to read.
 * @param label - the field path used in the error; defaults to `field`.
 * @returns the number.
 * @throws {WireDecodeError} when the field is absent or not a finite number.
 */
export function requireNumber(record: JsonRecord, field: string, label: string = field): number {
  const value = record[field]
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new WireDecodeError(label, 'is missing or not a finite number')
  }
  return value
}

/**
 * Read one optional finite number field.
 *
 * @param record - the containing object.
 * @param field - the field name.
 * @returns the number, or null when absent or not a finite number.
 */
export function optionalNumber(record: JsonRecord, field: string): number | null {
  const value = record[field]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * Require one array field.
 *
 * @param record - the containing object.
 * @param field - the object key to read.
 * @param label - the field path used in the error; defaults to `field`.
 * @returns the array.
 * @throws {WireDecodeError} when the field is absent or not an array.
 */
export function requireArray(
  record: JsonRecord,
  field: string,
  label: string = field,
): readonly unknown[] {
  const value = record[field]
  if (!Array.isArray(value)) throw new WireDecodeError(label, 'is missing or not an array')
  return value
}

/**
 * Read one optional array field.
 *
 * @param record - the containing object.
 * @param field - the field name.
 * @returns the array, or an empty array when absent or not an array.
 */
export function optionalArray(record: JsonRecord, field: string): readonly unknown[] {
  const value = record[field]
  return Array.isArray(value) ? value : []
}
