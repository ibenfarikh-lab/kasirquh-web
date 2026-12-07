import type { StockNote, SupplierPayment } from '../types'

export function hitungSisaHutang(total: number, dibayarAwal: number, cicilan: number): number {
  return Math.max(0, Math.round(total) - Math.round(dibayarAwal) - Math.round(cicilan))
}

export function statusBayarDariSisa(sisaHutang: number): 'lunas' | 'utang' {
  return sisaHutang > 0 ? 'utang' : 'lunas'
}

export function isLegacyNote(note: StockNote): boolean {
  return !note.journalId && note.statusBayar === 'lunas' && note.supplierId === null
}

export function tagBayar(note: StockNote): string {
  if (note.statusBayar === 'lunas') return 'LUNAS'
  if (note.sisaHutang > 0 && note.sisaHutang < note.total) return 'UTANG SEBAGIAN'
  return 'UTANG'
}

export function totalAgen(
  notes: StockNote[],
  payments: SupplierPayment[],
): { totalBelanja: number; sudahDibayar: number; sisaHutang: number } {
  const totalBelanja = notes.reduce((s, n) => s + Math.round(n.total || 0), 0)
  const sudahDibayar = payments.reduce((s, p) => s + Math.round(p.amount || 0), 0)
  const sisaHutang = notes.reduce((s, n) => s + Math.round(n.sisaHutang || 0), 0)
  return { totalBelanja, sudahDibayar, sisaHutang }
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
