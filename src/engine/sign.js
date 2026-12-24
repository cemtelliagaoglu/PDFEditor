// Certificate based digital signatures (PAdES-style detached CMS), next to the plain "picture of a signature".
import * as mupdf from 'mupdf'
import forge from 'node-forge'
import { openPdf, bytes } from './doc.js'
import { mat, num } from './content.js'

const bin = u8 => Buffer.from(u8).toString('latin1')
const utf8 = s => { try { return forge.util.decodeUtf8(s) } catch { return s } }
const cn = attrs => utf8(attrs.find(a => a.name === 'commonName')?.value || attrs.map(a => a.value).join(', '))

export function createIdentity({ name, organization, email, password }) {
  if (!name || !password) throw new Error('Name and password are required')
  const keys = forge.pki.rsa.generateKeyPair(2048), cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey; cert.serialNumber = '00' + forge.util.bytesToHex(forge.random.getBytesSync(15))
  cert.validity.notBefore = new Date(); cert.validity.notAfter = new Date(Date.now() + 5 * 365 * 864e5)
  const u = v => ({ value: v, valueTagClass: forge.asn1.Type.UTF8 })
  const who = [{ name: 'commonName', ...u(name) }, organization && { name: 'organizationName', ...u(organization) }, email && { name: 'emailAddress', value: email }].filter(Boolean)
  cert.setSubject(who); cert.setIssuer(who)
  cert.setExtensions([{ name: 'basicConstraints', cA: false }, { name: 'keyUsage', digitalSignature: true, nonRepudiation: true }])
  cert.sign(keys.privateKey, forge.md.sha256.create())
  return new Uint8Array(Buffer.from(forge.asn1.toDer(forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], password, { algorithm: 'aes256' })).getBytes(), 'latin1'))
}

function readIdentity(p12, password) {
  let store; try { store = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(bin(p12)), password) } catch { throw new Error('Could not open the certificate. Is the password right?') }
  const get = t => (store.getBags({ bagType: t })[t] || [])
  const key = [...get(forge.pki.oids.pkcs8ShroudedKeyBag), ...get(forge.pki.oids.keyBag)][0]?.key, certs = get(forge.pki.oids.certBag).map(b => b.cert).filter(Boolean)
  const cert = key && certs.find(c => c.publicKey.n?.equals(key.n))
  if (!cert) throw new Error('This file holds no usable RSA certificate')
  return { key, cert, certs }
}
export const identityInfo = (p12, password) => { const { cert } = readIdentity(p12, password); return { name: cn(cert.subject.attributes), issuer: cn(cert.issuer.attributes), until: cert.validity.notAfter.toISOString() } }

const ROOM = 16384 // bytes reserved for the CMS blob
export function signPdf(data, { p12, password, page = 0, rect, image, reason, location }) {
  const { key, cert, certs } = readIdentity(p12, password), now = new Date()
  if (cert.validity.notAfter < now) throw new Error('This certificate has expired')
  const { doc } = openPdf(data), name = cn(cert.subject.attributes)
  if (doc.getTrailer().get('Encrypt').isDictionary()) throw new Error('Remove the password before signing')
  const root = doc.getTrailer().get('Root'), p = doc.loadPage(page)
  if (!root.get('AcroForm').isDictionary()) root.put('AcroForm', doc.addObject({ Fields: [] }))
  const form = root.get('AcroForm'); if (!form.get('Fields').isArray()) form.put('Fields', doc.newArray())
  const stamp = now.toISOString().replace(/[-:T]/g, '').slice(0, 14)
  const sig = doc.addObject({ Type: 'Sig', Filter: 'Adobe.PPKLite', SubFilter: 'adbe.pkcs7.detached', ByteRange: [0, 1000000001, 1000000002, 1000000003], Contents: doc.newByteString(new Uint8Array(ROOM)), M: doc.newString(`D:${stamp}Z`), Name: doc.newString(name) })
  if (reason) sig.put('Reason', doc.newString(reason)); if (location) sig.put('Location', doc.newString(location))
  let n = 1; form.get('Fields').forEach(f => { if (f.get('T').isString() && /^Signature\d+$/.test(f.get('T').asString())) n = Math.max(n, +f.get('T').asString().slice(9) + 1) })
  const box = rect ? mupdf.Rect.transform(rect, mupdf.Matrix.invert(p.getTransform())) : [0, 0, 0, 0], w = box[2] - box[0], h = box[3] - box[1]
  const field = doc.addObject({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: doc.newString('Signature' + n), V: sig, Rect: box, F: 132, P: p.getObject() })
  if (rect) {
    const font = new mupdf.Font('Helvetica'), im = image && new mupdf.Image(image), res = { Font: { F: doc.addFont(font) } }, left = im ? w * 0.5 : 4
    let s = ''
    if (im) { const z = Math.min((w * 0.5 - 6) / im.getWidth(), (h - 4) / im.getHeight()); res.XObject = { I: doc.addImage(im) }; s += `q ${mat([im.getWidth() * z, 0, 0, im.getHeight() * z, 3, (h - im.getHeight() * z) / 2])} cm /I Do Q ` }
    const lines = ['Digitally signed by', name, now.toLocaleString(), reason].filter(Boolean), wide = t => [...t].reduce((a, c) => a + font.advanceGlyph(font.encodeCharacter(c)), 0)
    const size = Math.min(h / (lines.length * 1.3), (w - left - 4) / Math.max(...lines.map(wide)))
    lines.forEach((t, i) => { s += `BT /F ${num(size)} Tf ${num(left)} ${num((h + lines.length * size * 1.25) / 2 - size - i * size * 1.25)} Td <${[...t].map(c => font.encodeCharacter(c).toString(16).padStart(4, '0')).join('')}> Tj ET ` })
    field.put('AP', { N: doc.addStream(s, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, w, h], Resources: res }) })
  }
  form.get('Fields').push(field); form.put('SigFlags', 3)
  const po = p.getObject(); if (!po.get('Annots').isArray()) po.put('Annots', doc.newArray()); po.get('Annots').push(field)

  // appended as an incremental update, so signatures already in the file stay valid
  const out = Buffer.from(bytes(doc.saveToBuffer({ incremental: true }))), text = out.toString('latin1')
  const blank = '<' + '00'.repeat(ROOM) + '>', a = text.lastIndexOf(blank), br = /\[\s*0 1000000001 1000000002 1000000003\s*\]/.exec(text)
  if (a < 0 || !br) throw new Error('Could not reserve space for the signature')
  const b = a + blank.length
  out.write(`[0 ${a} ${b} ${out.length - b}]`.padEnd(br[0].length), br.index, 'latin1')
  const p7 = forge.pkcs7.createSignedData()
  p7.content = forge.util.createBuffer(Buffer.concat([out.subarray(0, a), out.subarray(b)]).toString('latin1'))
  certs.forEach(c => p7.addCertificate(c))
  p7.addSigner({ key, certificate: cert, digestAlgorithm: forge.pki.oids.sha256, authenticatedAttributes: [{ type: forge.pki.oids.contentType, value: forge.pki.oids.data }, { type: forge.pki.oids.messageDigest }, { type: forge.pki.oids.signingTime, value: now }] })
  p7.sign({ detached: true })
  const der = Buffer.from(forge.asn1.toDer(p7.toAsn1()).getBytes(), 'latin1')
  if (der.length > ROOM) throw new Error('The certificate chain is too large')
  out.write(der.toString('hex'), a + 1, 'latin1')
  return new Uint8Array(out)
}

export function verifyPdf(data, password) {
  const { doc } = openPdf(data, password), buf = Buffer.from(data), out = []
  const visit = f => {
    f.get('Kids').forEach(visit)
    const v = f.get('V'); if (!v.isDictionary() || !v.get('ByteRange').isArray()) return
    const r = v.get('ByteRange').asJS(), res = { field: f.get('T').isString() ? f.get('T').asString() : '', name: v.get('Name').isString() ? v.get('Name').asString() : '', reason: v.get('Reason').isString() ? v.get('Reason').asString() : '', valid: false }
    out.push(res)
    try {
      // The gap must be exactly the signature blob, otherwise unsigned content could hide in it.
      const gap = buf.subarray(r[0] + r[1], r[2]).toString('latin1')
      if (r.length !== 4 || r[0] !== 0 || !/^<[0-9a-fA-F\s]*>$/.test(gap)) throw new Error('Malformed signature range')
      const signed = Buffer.concat([buf.subarray(0, r[1]), buf.subarray(r[2], r[2] + r[3])]).toString('latin1')
      const p7 = forge.pkcs7.messageFromAsn1(forge.asn1.fromDer(forge.util.createBuffer(Buffer.from(gap.slice(1, -1).replace(/\s/g, ''), 'hex').toString('latin1')), { parseAllBytes: false })), c = p7.rawCapture
      const algo = forge.pki.oids[forge.asn1.derToOid(c.digestAlgorithm)], digest = s => forge.md[algo].create().update(s)
      const attrs = c.authenticatedAttributes || [], md = attrs.find(x => forge.asn1.derToOid(x.value[0].value) === forge.pki.oids.messageDigest)
      const okDigest = md ? md.value[1].value[0].value === digest(signed).digest().getBytes() : true
      const set = attrs.length ? forge.asn1.toDer(forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SET, true, attrs)).getBytes() : signed
      const cert = p7.certificates.find(x => { try { return x.publicKey.verify(digest(set).digest().getBytes(), c.signature) } catch { return false } })
      if (cert) Object.assign(res, { signer: cn(cert.subject.attributes), issuer: cn(cert.issuer.attributes), selfSigned: cert.isIssuer(cert), until: cert.validity.notAfter.toISOString() })
      res.valid = okDigest && !!cert
      res.whole = r[2] + r[3] >= buf.length - 2 // anything after this was added later
      if (!res.valid) res.error = okDigest ? 'The signature does not match its certificate' : 'The document was changed after signing'
    } catch (e) { res.error = /^(Malformed|Unsupported)/.test(e.message) ? e.message : 'This kind of signature cannot be checked' }
  }
  doc.getTrailer().get('Root').get('AcroForm').get('Fields').forEach(visit)
  return out
}
