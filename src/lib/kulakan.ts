import type { StockNote, SupplierPayment } from '../types'

export function hitungSisaHutang(total: number, dibayarAwal: number, cicilan: number): number {
  return Math.max(0, Math.round(total) - Math.round(dibayarAwal) - Math.round(cicilan))
}

export function statusBayarDariSisa(sisaHutang: number): 'lunas' | 'utang' {
  return sisaHutang > 0 ? 'utang' : 'lunas'
}

export function isLegacyNote(note: {
  journalId: string | null
  statusBayar: 'lunas' | 'utang'
  supplierId: string | null
}): boolean {
  return !note.journalId && note.statusBayar === 'lunas' && note.supplierId === null
}

export function tagBayar(note: StockNote): string {
  if (note.sisaHutang <= 0) return note.caraBayar === 'tunai' ? 'TUNAI' : 'LUNAS'
  if (note.sisaHutang < note.total) return 'UTANG SEBAGIAN'
  return 'UTANG'
}

export function sudahDibayarSebagian(note: {
  statusBayar: 'lunas' | 'utang'
  sisaHutang: number
  total: number
}): boolean {
  return note.statusBayar === 'utang' && note.sisaHutang > 0 && note.sisaHutang < note.total
}

export function alasanBlokirHapus(note: {
  statusBayar: 'lunas' | 'utang'
  sisaHutang: number
  total: number
}): string | null {
  if (sudahDibayarSebagian(note))
    return 'Catatan ini sudah dibayar sebagian — lunasi dulu sebelum dihapus atau dibatalkan'
  return null
}

export function agenTerkunci(note: StockNote): boolean {
  if (isLegacyNote(note)) return false
  return note.total - note.sisaHutang > 0
}

export function totalAgen(notes: StockNote[]): {
  totalBelanja: number
  sudahDibayar: number
  sisaHutang: number
} {
  // A3: tunai tak pernah menulis baris supplier_payments, jadi Σ payment
  // meremehkan agen yang belanjanya tunai. Sudah dibayar = Σ(total − sisa)
  // per catatan — konsisten dengan invarian A1 (total = dibayar + sisa).
  // Total per agen tidak difilter bulan (semua riwayat) — dipertahankan.
  const totalBelanja = notes.reduce((s, n) => s + Math.round(n.total || 0), 0)
  const sudahDibayar = notes.reduce(
    (s, n) => s + (Math.round(n.total || 0) - Math.round(n.sisaHutang || 0)),
    0,
  )
  const sisaHutang = notes.reduce((s, n) => s + Math.round(n.sisaHutang || 0), 0)
  return { totalBelanja, sudahDibayar, sisaHutang }
}

/** A2: total yang sudah dibayar untuk satu catatan = Σ baris supplier_payments
 *  per noteId (baris dibayar-awal + tiap cicilan). Field `dibayar` di dokumen
 *  tetap berarti dibayar-awal saja — JANGAN dipakai untuk tampilan ini, karena
 *  catatan lama yang lunas lewat cicilan akan tampil kurang. */
export function jumlahDibayarCatatan(payments: SupplierPayment[], noteId: string): number {
  return payments.reduce(
    (s, p) => (p.noteId === noteId ? s + Math.round(p.amount || 0) : s),
    0,
  )
}

/** A1: total yang sudah dibayar saat ubah total. Baris supplier_payments SUDAH
 *  mencakup dibayar-awal (ditulis bersama catatan) + tiap cicilan, jadi jumlah
 *  baris = total yang sudah dibayar; field `dibayar` hanya fallback bila belum
 *  ada baris pembayaran (tunai/legacy). Menjumlahkan keduanya = double-count
 *  dibayar-awal (temuan A1: guard lama menolak total baru yang sah). */
export function sudahDibayarSaatUbah(dibayarField: number, paymentAmounts: number[]): number {
  const dariBaris = paymentAmounts.reduce((s, a) => s + Math.round(Number(a) || 0), 0)
  return dariBaris > 0 ? dariBaris : Math.round(Number(dibayarField) || 0)
}

/** B12: dibayar di awal tidak boleh melebihi total belanja. `dibayarAwal ==
 *  total` (lunas penuh di awal) tetap diizinkan; nilai ≤ 0 tidak diubah. */
export function validasiDibayarAwal(
  total: number,
  dibayarAwal: number,
): { ok: boolean; pesan: string } {
  if (Math.round(dibayarAwal) > Math.round(total))
    return { ok: false, pesan: 'Dibayar di awal melebihi total belanja ' + Math.round(total) }
  return { ok: true, pesan: '' }
}

export function sisaHutangSetelahBayar(sisaHutang: number, bayar: number): number {
  return Math.max(0, Math.round(sisaHutang) - Math.round(bayar))
}

export function validasiPembayaran(
  sisaHutang: number,
  bayar: number,
): { ok: boolean; pesan: string } {
  const jumlah = Math.round(bayar)
  if (!jumlah || jumlah <= 0) return { ok: false, pesan: 'Isi jumlah pembayaran' }
  if (jumlah > Math.round(sisaHutang))
    return { ok: false, pesan: 'Jumlah melebihi sisa hutang ' + sisaHutang }
  return { ok: true, pesan: '' }
}
