// Files the agent sends into the thread: a contact card (tap to save in iOS Contacts) and a lead list for a CRM.

export type Lead = {
  name: string
  title?: string
  company?: string
  location?: string
  linkedinUrl?: string
  email?: string
  emailVerified?: boolean
}

const vcardText = (s: string) => s.replace(/\\/g, '\\\\').replace(/\r?\n|\r/g, '\\n').replace(/([,;])/g, '\\$1')

export function toVCard(lead: Lead): string {
  const words = lead.name.trim().split(/\s+/)
  const last = words.length > 1 ? words.pop()! : ''
  const lines = ['BEGIN:VCARD', 'VERSION:3.0', `N:${vcardText(last)};${vcardText(words.join(' '))};;;`, `FN:${vcardText(lead.name.trim())}`]
  if (lead.company) lines.push(`ORG:${vcardText(lead.company)}`)
  if (lead.title) lines.push(`TITLE:${vcardText(lead.title)}`)
  if (lead.email) lines.push(`EMAIL;TYPE=WORK:${vcardText(lead.email)}`)
  if (lead.linkedinUrl) lines.push(`URL:${vcardText(lead.linkedinUrl)}`)
  const note = ['Found with LinkedOut', lead.email && !lead.emailVerified ? 'email not verified' : ''].filter(Boolean).join('; ')
  lines.push(`NOTE:${vcardText(note)}`, 'END:VCARD')
  return lines.join('\r\n') + '\r\n'
}

/** Quotes a cell, and defuses text a spreadsheet would run as a formula (profile text is written by strangers). */
function cell(value: unknown): string {
  let s = value === undefined ? '' : String(value)
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return `"${s.replace(/"/g, '""')}"`
}

export function toCsv(leads: Lead[]): string {
  const rows = leads.map((l) => [l.name, l.title, l.company, l.location, l.linkedinUrl, l.email, l.email ? (l.emailVerified ? 'yes' : 'no') : ''])
  return [['name', 'title', 'company', 'location', 'linkedin_url', 'email', 'email_verified'], ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n'
}

export const fileName = (name: string, ext: string) =>
  `${name.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').toLowerCase().slice(0, 60) || 'contact'}.${ext}`

/**
 * Names, emails and links that go into a file must already be in the conversation or in this turn's tool results.
 * Returns what is not, so a model slip cannot put an invented address in someone's contacts.
 */
export function ungrounded(lead: Lead, evidence: string): string[] {
  const haystack = evidence.toLowerCase()
  return [lead.name, lead.email, lead.linkedinUrl].filter((v): v is string => !!v && !haystack.includes(v.toLowerCase().replace(/\/+$/, '')))
}
