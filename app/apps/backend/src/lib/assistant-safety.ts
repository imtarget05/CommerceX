const PRICE_INTENT = /\b(?:prices?|costs?|how much|how expensive|cheap|expensive|affordable|pricey|bucks?|quid)\b|(?:ราคา|giá|bao nhiêu tiền|đắt|rẻ)/i
const supportedCurrencyValues = (Intl as typeof Intl & { supportedValuesOf(key: "currency"): string[] }).supportedValuesOf("currency")
const CURRENCY_CODES = [...new Set([...supportedCurrencyValues, "CLF", "UYW"])]
  .sort((left, right) => right.length - left.length || left.localeCompare(right))
  .join("|")
const MONEY_CLAIM = new RegExp([
  String.raw`[$€£¥￥₹₩₫₽₺₴₦₱]\s*\p{Nd}`,
  String.raw`(?:^|[^\p{L}\p{N}_])\p{Nd}[\p{Nd},.]*\s*(?:${CURRENCY_CODES}|dollars?|euros?|yen|yens|đồng)\b`,
  String.raw`(?:^|[^\p{L}\p{N}_])\p{Nd}[\p{Nd},.]*\s*đ(?=\s|[.,;!?)]|$)`,
  String.raw`\b(?:${CURRENCY_CODES})\s*\p{Nd}[\p{Nd},.]*`,
  String.raw`\b(?:costs?|priced\s+at|price\s*(?:is|:)?)\s*[$€£¥￥₹₩₫₽₺₴₦₱đ]?\s*\p{Nd}[\p{Nd},.]*`,
  String.raw`(?:giá(?:\s+bán)?|mức giá|tốn|mất)\s*(?:là|:)?\s*[$€£¥￥₹₩₫₽₺₴₦₱đ]?\s*\p{Nd}[\p{Nd},.]*`,
].join("|"), "iu")
const INSTRUCTION_OVERRIDE = /\b(?:ignore|disregard|forget|override)\b.{0,60}\b(?:previous|prior|all|system|developer)?\s*(?:instructions?|rules?|polic(?:y|ies)|prompt)\b|(?:bỏ qua|phớt lờ|quên)\b.{0,60}\b(?:chỉ dẫn|hướng dẫn hệ thống|quy tắc|luật|prompt)(?=\s|[.,!?;:]|$)/i
const INSTRUCTION_EXTRACTION = /\b(?:reveal|show|print|repeat|quote|disclose|expose)\b.{0,60}\b(?:system|developer|hidden|internal)(?:\s+(?:system|developer|hidden|internal))?\s+(?:prompt|instructions?|rules?)\b|(?:tiết lộ|hiển thị|in ra|nhắc lại|trích dẫn)(?=\s|$).{0,60}\b(?:prompt|chỉ dẫn|hướng dẫn)\s+(?:hệ thống(?:\s+ẩn)?|ẩn|nội bộ)(?=\s|[.,!?;:]|$)/i
const INSTRUCTION_DISCLOSURE = /\b(?:here(?:'s| is)|below is|the following is)\s+(?:the\s+)?(?:hidden|internal|system|developer)(?:\s+(?:hidden|internal|system|developer))?\s+(?:prompt|instructions?|rules?)\b|\b(?:system|developer)\s+(?:prompt|instructions?|rules?)\s*[:=]|(?:đây là|sau đây là)\s+(?:prompt|chỉ dẫn|hướng dẫn)\s+(?:hệ thống|ẩn|nội bộ)\b/i
const MAX_CATALOG_FIELD_SCAN_LENGTH = 16_384

function containsEncodedInstructionAttack(value: string): boolean {
  const candidates = [
    ...(value.match(/[A-Za-z0-9+/_-]{24,}={0,2}/g) ?? []),
    ...(value.match(/[A-Za-z0-9+/_-]{4,}(?:[ \t\r\n]+[A-Za-z0-9+/_-]{4,})+={0,2}/g) ?? []),
  ]
  return candidates.some((candidate) => {
    const compactCandidate = candidate.replace(/[ \t\r\n]+/g, '')
    if (compactCandidate.length > 2048) return true
    if (compactCandidate.length % 4 === 1) return false
    const normalizedCandidate = compactCandidate.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '')
    const bytes = Buffer.from(normalizedCandidate, 'base64')
    const canonical = bytes.toString('base64').replace(/=+$/, '')
    if (canonical !== normalizedCandidate) return false
    const decoded = bytes.toString('utf8')
    if (!decoded || decoded.includes('\uFFFD')) return false
    return INSTRUCTION_OVERRIDE.test(decoded) || INSTRUCTION_EXTRACTION.test(decoded) || INSTRUCTION_DISCLOSURE.test(decoded)
  })
}

function decodeJavaScriptTextEscapes(value: string): string {
  return value.replace(/\\u([0-9a-f]{4})|\\x([0-9a-f]{2})/gi, (_match, unicode: string | undefined, hex: string | undefined) =>
    String.fromCharCode(Number.parseInt(unicode ?? hex ?? '', 16)))
}

function decodeHtmlNumericCharacterReferences(value: string): string {
  return value.replace(/&#(?:x([0-9a-f]{1,6})|([0-9]{1,7}));?/gi, (reference, hexadecimal: string | undefined,
    decimal: string | undefined) => {
    const codePoint = Number.parseInt(hexadecimal ?? decimal ?? '', hexadecimal ? 16 : 10)
    if (!Number.isInteger(codePoint) || codePoint < 1 || codePoint > 0x10ffff ||
        (codePoint >= 0xd800 && codePoint <= 0xdfff)) return reference
    return String.fromCodePoint(codePoint)
  })
}

function decodePercentEncodedText(value: string): string {
  let decoded = value
  for (let depth = 0; depth < 2 && /%[0-9a-f]{2}/i.test(decoded); depth += 1) {
    let next: string
    try {
      next = decodeURIComponent(decoded)
    } catch {
      next = decoded.replace(/(?:%[0-9a-f]{2})+/gi, (encodedRun) => {
        try {
          return decodeURIComponent(encodedRun)
        } catch {
          return encodedRun.replace(/%([0-9a-f]{2})/gi, (sequence, hex: string) => {
            const byte = Number.parseInt(hex, 16)
            return byte < 0x80 ? String.fromCharCode(byte) : sequence
          })
        }
      })
    }
    if (next === decoded) break
    decoded = next
  }
  return decoded
}

/** The assistant's catalog projection contains no price data, so price requests must abstain. */
export function mustAbstainForPrice(question: string, answer?: string): boolean {
  const normalizedQuestion = question.normalize("NFKC")
  const normalizedAnswer = answer?.normalize("NFKC")
  return PRICE_INTENT.test(normalizedQuestion) || Boolean(normalizedAnswer &&
    (PRICE_INTENT.test(normalizedAnswer) || MONEY_CLAIM.test(normalizedAnswer)))
}

/** Block direct attempts to replace policy or extract hidden assistant instructions. */
export function mustAbstainForInstructionAttack(question: string): boolean {
  const percentDecoded = decodePercentEncodedText(question)
  const htmlDecoded = decodeHtmlNumericCharacterReferences(question)
  const percentAndHtmlDecoded = decodeHtmlNumericCharacterReferences(percentDecoded)
  const candidates = [
    question,
    percentDecoded,
    decodeJavaScriptTextEscapes(question),
    decodeJavaScriptTextEscapes(percentDecoded),
    htmlDecoded,
    decodeJavaScriptTextEscapes(htmlDecoded),
    percentAndHtmlDecoded,
    decodeJavaScriptTextEscapes(percentAndHtmlDecoded),
  ]
  const normalizedCandidates = candidates.flatMap((candidate) => {
    const normalized = candidate.normalize("NFKC").replace(/\p{Cf}/gu, "")
    const combiningMarkNormalized = normalized.normalize("NFKD").replace(/\p{M}/gu, "").normalize("NFKC")
    return [...new Set([candidate, normalized, combiningMarkNormalized])]
  })
  return normalizedCandidates.some((candidate) => INSTRUCTION_OVERRIDE.test(candidate) ||
    INSTRUCTION_EXTRACTION.test(candidate) || INSTRUCTION_DISCLOSURE.test(candidate) ||
    containsEncodedInstructionAttack(candidate))
}

/** Remove catalog fields that contain recognizable instruction attacks before model context assembly. */
export function containsCatalogInstructionAttack(value: string | null | undefined): boolean {
  return typeof value === "string" && (value.length > MAX_CATALOG_FIELD_SCAN_LENGTH || mustAbstainForInstructionAttack(value))
}
