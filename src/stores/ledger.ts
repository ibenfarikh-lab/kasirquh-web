import { create } from 'zustand'
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type DocumentReference,
  type Firestore,
  type QueryDocumentSnapshot,
} from 'firebase/firestore'
import { getDb, requireOnline } from '../lib/firebase'
import { money } from '../lib/format'
import { todayKeyJakarta, withTimeout, WRITE_TIMEOUT_MS } from '../lib/firestore'
import {
  alasanBlokirHapus,
  hitungSisaHutang,
  isLegacyNote,
  statusBayarDariSisa,
  sudahDibayarSaatUbah,
  validasiDibayarAwal,
} from '../lib/kulakan'
import type { JournalEntry, StockNote, Supplier, SupplierPayment } from '../types'
import { assertAdmin } from './auth'
import { useSettingsStore } from './settings'

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function dateKeyOf(ts: { toDate?: () => Date } | null | undefined): string {
  const d = ts && typeof ts.toDate === 'function' ? ts.toDate() : new Date()
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
}

function timeOf(ts: { toDate?: () => Date } | null | undefined): string {
  const d = ts && typeof ts.toDate === 'function' ? ts.toDate() : new Date()
  try {
    return new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
      .format(d)
      .replace('.', ':')
  } catch {
    return ''
  }
}

export function mapJournal(d: QueryDocumentSnapshot<DocumentData>): JournalEntry {
  const data = d.data() || {}
  const cat = data.category || 'lainnya'
  let type = 'Lainnya'
  if (cat === 'penjualan') type = 'Penjualan'
  else if (cat === 'kulakan') type = 'Kulakan'
  else if (cat === 'beban_promosi') type = 'Penukaran koin'
  else if (String(data.note || '') === 'Saldo awal kas') type = 'Saldo Awal'
  return {
    id: d.id,
    date: dateKeyOf(data.createdAt),
    time: timeOf(data.createdAt),
    direction: data.type === 'pengeluaran' ? 'expense' : 'income',
    type: type,
    description: String(data.note || 'Transaksi'),
    amount: Math.round(Number(data.amount) || 0),
    source: String(data.refId || 'Manual'),
    method: String(data.method || ''),
    profit: Math.round(Number(data.profit) || 0),
    itemCount: Math.round(Number(data.itemCount) || 0),
  }
}

export function mapStockNote(d: QueryDocumentSnapshot<DocumentData>): StockNote {
  const data = d.data() || {}
  const total = Math.round(Number(data.total) || 0)
  const statusBayar = data.statusBayar === 'utang' ? 'utang' : 'lunas'
  const dibayar = Math.round(
    Number(data.dibayar ?? (statusBayar === 'utang' ? 0 : total)) || 0,
  )
  const sisaHutang =
    statusBayar === 'utang'
      ? Math.max(0, Math.round(Number(data.sisaHutang ?? total - dibayar) || 0))
      : 0
  return {
    id: d.id,
    date: String(data.date || todayKeyJakarta()),
    supplier: String(data.supplier || ''),
    supplierId: data.supplierId ? String(data.supplierId) : null,
    items: (data.items || []).map((it: DocumentData) => ({
      name: String(it.name || 'Barang'),
      qty: String(it.qty || '1'),
      productId: it.productId ? String(it.productId) : undefined,
      qtyPcs: Number(it.qtyPcs) > 0 ? Math.round(Number(it.qtyPcs)) : undefined,
      oldCost: Number(it.oldCost) > 0 ? Math.round(Number(it.oldCost)) : undefined,
      oldPrice: Number(it.oldPrice) > 0 ? Math.round(Number(it.oldPrice)) : undefined,
    })),
    total: total,
    source: String(data.source || 'manual'),
    statusBayar: statusBayar,
    sisaHutang: sisaHutang,
    dibayar: dibayar,
    journalId: data.journalId ? String(data.journalId) : null,
    caraBayar: data.caraBayar === 'utang' ? 'utang' : data.caraBayar === 'tunai' ? 'tunai' : undefined,
  }
}

export function mapSupplier(d: QueryDocumentSnapshot<DocumentData>): Supplier {
  const data = d.data() || {}
  return {
    id: d.id,
    name: String(data.name || ''),
    phone: String(data.phone || ''),
    note: String(data.note || ''),
  }
}

export function mapSupplierPayment(d: QueryDocumentSnapshot<DocumentData>): SupplierPayment {
  const data = d.data() || {}
  return {
    id: d.id,
    supplierId: String(data.supplierId || ''),
    supplier: String(data.supplier || ''),
    noteId: String(data.noteId || ''),
    amount: Math.round(Number(data.amount) || 0),
    date: String(data.date || ''),
    method: String(data.method || 'Kas'),
    journalId: data.journalId ? String(data.journalId) : null,
  }
}

interface ModalPenulis {
  set(
    ref: DocumentReference<DocumentData>,
    data: DocumentData,
    options: { merge: boolean },
  ): unknown
}

function sesuaikanModal(
  tulis: ModalPenulis,
  db: Firestore,
  delta: number,
  ts: unknown,
): void {
  if (!delta) return
  tulis.set(
    doc(db, 'store_settings', 'main'),
    { modal: increment(delta), updatedAt: ts },
    { merge: true },
  )
}

function qtyPcsDariTeks(qty: unknown): number {
  const m = /^(\d+)\s*pcs/i.exec(String(qty || '').trim())
  if (!m) return 0
  return Math.round(Number(m[1]) || 0)
}

async function recordPaymentTx(
  db: Firestore,
  noteId: string,
  jumlah: number,
  date: string,
): Promise<void> {
  const ts = serverTimestamp()
  await withTimeout(
    runTransaction(db, async (t) => {
      const noteRef = doc(db, 'stock_notes', noteId)
      const snap = await t.get(noteRef)
      if (!snap.exists()) throw new Error('Catatan tidak ditemukan')
      const old = snap.data() || {}
      const sisa = Math.round(Number(old.sisaHutang) || 0)
      if (old.statusBayar !== 'utang' || sisa <= 0)
        throw new Error('Catatan ini sudah lunas')
      if (jumlah > sisa) throw new Error('Jumlah melebihi sisa hutang')
      const supplierId = String(old.supplierId || '')
      const supplier = String(old.supplier || '')
      const jref = doc(collection(db, 'journal'))
      t.set(jref, {
        type: 'pengeluaran',
        category: 'kulakan',
        amount: jumlah,
        note: 'Bayar hutang · ' + supplier,
        refId: supplier,
        method: 'Kas',
        profit: 0,
        itemCount: 0,
        createdAt: ts,
      })
      t.set(doc(collection(db, 'supplier_payments')), {
        supplierId: supplierId,
        supplier: supplier,
        noteId: noteId,
        amount: jumlah,
        date: String(date),
        method: 'Kas',
        journalId: jref.id,
        createdAt: ts,
      })
      sesuaikanModal(t, db, -jumlah, ts)
      const sisaBaru = sisa - jumlah
      t.update(noteRef, {
        sisaHutang: sisaBaru,
        statusBayar: sisaBaru > 0 ? 'utang' : 'lunas',
        updatedAt: ts,
      })
    }),
    WRITE_TIMEOUT_MS,
    'Bayar hutang',
  )
}

export interface JournalInput {
  direction: 'income' | 'expense'
  type: string
  description: string
  amount: number
  orderId?: string
  source?: string
  method?: string
  profit?: number
  itemCount?: number
}

export interface RestockItem {
  productId?: string
  name: string
  qtyPcs: number
  unitCost: number
  costChoice: 'new' | 'avg'
  salePrice: number
  lineTotal: number
}

interface LedgerState {
  journalEntries: JournalEntry[]
  purchaseNotes: Record<string, StockNote[]>
  suppliers: Supplier[]
  allPurchaseNotes: StockNote[]
  allSupplierPayments: SupplierPayment[]
  loading: boolean

  subscribeJournal: () => () => void
  subscribeSuppliers: () => () => void
  clearRole: () => void

  recordJournal: (entry: JournalInput) => Promise<void>
  saveRestock: (input: {
    supplier: string
    supplierId?: string | null
    items: RestockItem[]
    total: number
    caraBayar?: 'tunai' | 'utang'
    dibayar?: number
  }) => Promise<void>
  addManualPurchaseNote: (input: {
    supplier: string
    supplierId?: string | null
    items: string[]
    total: number
    caraBayar?: 'tunai' | 'utang'
    dibayar?: number
  }) => Promise<void>
  updateStockNote: (
    docId: string,
    input: {
      supplier: string
      supplierId?: string | null
      items: {
        name: string
        qty: string
        productId?: string
        qtyPcs?: number
        oldCost?: number
        oldPrice?: number
      }[]
      total: number
    },
  ) => Promise<void>
  deleteStockNote: (docId: string) => Promise<void>
  cancelStockNote: (docId: string) => Promise<{ skippedStock: string[] }>
  loadStockNotes: (dateStr?: string) => Promise<number>
  loadKulakanData: () => Promise<number>
  addSupplier: (input: { name: string; phone?: string; note?: string }) => Promise<string>
  updateSupplier: (
    id: string,
    input: { name: string; phone?: string; note?: string },
  ) => Promise<void>
  deleteSupplier: (id: string) => Promise<void>
  payDebt: (input: { noteId: string; amount: number; date: string }) => Promise<void>
  payAllDebts: (supplierId: string) => Promise<{ count: number; total: number }>
}

export const useLedgerStore = create<LedgerState>()((set) => ({
  journalEntries: [],
  purchaseNotes: {},
  suppliers: [],
  allPurchaseNotes: [],
  allSupplierPayments: [],
  loading: true,

  subscribeJournal: () => {
    const unsub = onSnapshot(
      query(collection(getDb(), 'journal'), orderBy('createdAt', 'desc'), limit(200)),
      (snap) => {
        set({ journalEntries: snap.docs.map((d) => mapJournal(d)), loading: false })
      },
      (err) => {
        console.error('[KasirQuh] langganan "journal" gagal:', err)
        set({ loading: false })
      },
    )
    return unsub
  },

  subscribeSuppliers: () => {
    const unsub = onSnapshot(
      query(collection(getDb(), 'suppliers'), orderBy('name')),
      (snap) => {
        set({ suppliers: snap.docs.map((d) => mapSupplier(d)) })
      },
      (err) => {
        console.error('[KasirQuh] langganan "suppliers" gagal:', err)
      },
    )
    return unsub
  },

  clearRole: () => {
    set({
      journalEntries: [],
      purchaseNotes: {},
      suppliers: [],
      allPurchaseNotes: [],
      allSupplierPayments: [],
      loading: true,
    })
  },

  recordJournal: async (entry) => {
    requireOnline()
    assertAdmin()
    const category =
      {
        Penjualan: 'penjualan',
        Kulakan: 'kulakan',
        'Penukaran koin': 'beban_promosi',
        'Saldo Awal': 'lainnya',
        Lainnya: 'lainnya',
      }[entry.type] || 'lainnya'
    await withTimeout(
      addDoc(collection(getDb(), 'journal'), {
        type: entry.direction === 'expense' ? 'pengeluaran' : 'pemasukan',
        category: category,
        amount: Math.round(Number(entry.amount) || 0),
        note: String(entry.description || 'Transaksi'),
        refId: String(entry.orderId || entry.source || ''),
        method: String(entry.method || ''),
        profit: Math.round(Number(entry.profit) || 0),
        itemCount: Math.round(Number(entry.itemCount) || 0),
        createdAt: serverTimestamp(),
      }),
      WRITE_TIMEOUT_MS,
      'Catat jurnal',
    )
  },

  saveRestock: async ({ supplier, supplierId, items, total, caraBayar, dibayar }) => {
    requireOnline()
    assertAdmin()
    if (!items || !items.length) throw new Error('Tidak ada barang belanjaan')
    const db = getDb()
    const ts = serverTimestamp()
    const dateKey = todayKeyJakarta()
    const lowStockThreshold = useSettingsStore.getState().lowStockDefault
    const tunai = caraBayar !== 'utang'
    const totalBulat = Math.round(total)
    // B12: dibayar-awal melebihi total DITOLAK (bukan di-clamp diam-diam).
    // dibayarAwal == total (lunas penuh di awal) tetap diizinkan.
    if (!tunai) {
      const cekDibayar = validasiDibayarAwal(totalBulat, Number(dibayar) || 0)
      if (!cekDibayar.ok) throw new Error(cekDibayar.pesan)
    }
    const dibayarAwal = tunai ? totalBulat : Math.max(0, Math.round(Number(dibayar) || 0))
    const sisaHutang = tunai ? 0 : hitungSisaHutang(totalBulat, dibayarAwal, 0)
    const statusBayar = statusBayarDariSisa(sisaHutang)

    await withTimeout(
      runTransaction(db, async (t) => {
        const noteItems: {
          name: string
          qty: string
          price: number
          productId?: string
          qtyPcs?: number
          oldCost?: number
          oldPrice?: number
        }[] = []
        for (const item of items) {
          if (item.productId) {
            const ref = doc(db, 'products', item.productId)
            const snap = await t.get(ref)
            if (!snap.exists()) throw new Error('Produk "' + item.name + '" tidak ditemukan')
            const pd = snap.data() || {}
            const oldStock = Math.max(0, Number(pd.stock) || 0)
            const oldCost = Math.max(0, Math.round(Number(pd.costPrice) || 0))
            const newCost =
              item.costChoice === 'new'
                ? item.unitCost
                : oldStock + item.qtyPcs > 0
                  ? Math.round(
                      (oldCost * oldStock + item.unitCost * item.qtyPcs) / (oldStock + item.qtyPcs),
                    )
                  : item.unitCost
            t.update(ref, {
              stock: increment(item.qtyPcs),
              costPrice: newCost,
              price: Math.round(item.salePrice),
              updatedAt: ts,
            })
            noteItems.push({
              name: item.name,
              qty: item.qtyPcs + ' pcs',
              price: item.lineTotal,
              productId: item.productId,
              qtyPcs: item.qtyPcs,
              oldCost: oldCost,
              oldPrice: Math.max(0, Math.round(Number(pd.price) || 0)),
            })
          } else {
            const ref = doc(collection(db, 'products'))
            t.set(ref, {
              name: item.name,
              category: 'Lainnya',
              unit: 'pcs',
              price: Math.round(item.salePrice),
              costPrice: item.unitCost,
              stock: item.qtyPcs,
              lowStockAt: lowStockThreshold,
              photoUrl: '',
              barcode: '',
              isActive: true,
              createdAt: ts,
              updatedAt: ts,
            })
            noteItems.push({
              name: item.name,
              qty: item.qtyPcs + ' pcs',
              price: item.lineTotal,
              productId: ref.id,
              qtyPcs: item.qtyPcs,
            })
          }
        }
        const noteRef = doc(collection(db, 'stock_notes'))
        let journalId: string | null = null
        if (tunai) {
          const jref = doc(collection(db, 'journal'))
          journalId = jref.id
          t.set(jref, {
            type: 'pengeluaran',
            category: 'kulakan',
            amount: totalBulat,
            note: 'Kulakan · Belanja Stok',
            refId: supplier,
            method: 'Kas',
            profit: 0,
            itemCount: 0,
            createdAt: ts,
          })
          sesuaikanModal(t, db, -totalBulat, ts)
        } else if (dibayarAwal > 0) {
          const jref = doc(collection(db, 'journal'))
          t.set(jref, {
            type: 'pengeluaran',
            category: 'kulakan',
            amount: dibayarAwal,
            note: 'Bayar hutang · ' + supplier,
            refId: supplier,
            method: 'Kas',
            profit: 0,
            itemCount: 0,
            createdAt: ts,
          })
          t.set(doc(collection(db, 'supplier_payments')), {
            supplierId: supplierId || '',
            supplier: supplier,
            noteId: noteRef.id,
            amount: dibayarAwal,
            date: dateKey,
            method: 'Kas',
            journalId: jref.id,
            createdAt: ts,
          })
          sesuaikanModal(t, db, -dibayarAwal, ts)
        }
        t.set(noteRef, {
          date: dateKey,
          supplier: supplier,
          supplierId: supplierId || null,
          items: noteItems,
          total: totalBulat,
          source: 'belanja_stok',
          statusBayar: statusBayar,
          caraBayar: tunai ? 'tunai' : 'utang',
          sisaHutang: sisaHutang,
          dibayar: dibayarAwal,
          journalId: journalId,
          createdAt: ts,
        })
      }),
      WRITE_TIMEOUT_MS,
      'Simpan belanja stok',
    )
  },

  addManualPurchaseNote: async ({ supplier, supplierId, items, total, caraBayar, dibayar }) => {
    requireOnline()
    assertAdmin()
    const db = getDb()
    const ts = serverTimestamp()
    const dateKey = todayKeyJakarta()
    const tunai = caraBayar !== 'utang'
    const totalBulat = Math.round(total)
    // B12: dibayar-awal melebihi total DITOLAK (bukan di-clamp diam-diam).
    if (!tunai) {
      const cekDibayar = validasiDibayarAwal(totalBulat, Number(dibayar) || 0)
      if (!cekDibayar.ok) throw new Error(cekDibayar.pesan)
    }
    const dibayarAwal = tunai ? totalBulat : Math.max(0, Math.round(Number(dibayar) || 0))
    const sisaHutang = tunai ? 0 : hitungSisaHutang(totalBulat, dibayarAwal, 0)
    const statusBayar = statusBayarDariSisa(sisaHutang)
    const batch = writeBatch(db)
    const noteRef = doc(collection(db, 'stock_notes'))
    let journalId: string | null = null
    if (tunai) {
      const jref = doc(collection(db, 'journal'))
      journalId = jref.id
      batch.set(jref, {
        type: 'pengeluaran',
        category: 'kulakan',
        amount: totalBulat,
        note: 'Kulakan · Catatan manual',
        refId: supplier,
        method: 'Kas',
        profit: 0,
        itemCount: 0,
        createdAt: ts,
      })
      sesuaikanModal(batch, db, -totalBulat, ts)
    } else if (dibayarAwal > 0) {
      const jref = doc(collection(db, 'journal'))
      batch.set(jref, {
        type: 'pengeluaran',
        category: 'kulakan',
        amount: dibayarAwal,
        note: 'Bayar hutang · ' + supplier,
        refId: supplier,
        method: 'Kas',
        profit: 0,
        itemCount: 0,
        createdAt: ts,
      })
      batch.set(doc(collection(db, 'supplier_payments')), {
        supplierId: supplierId || '',
        supplier: supplier,
        noteId: noteRef.id,
        amount: dibayarAwal,
        date: dateKey,
        method: 'Kas',
        journalId: jref.id,
        createdAt: ts,
      })
      sesuaikanModal(batch, db, -dibayarAwal, ts)
    }
    batch.set(noteRef, {
      date: dateKey,
      supplier: supplier,
      supplierId: supplierId || null,
      items: items.map((name) => ({ name: String(name), qty: '1' })),
      total: totalBulat,
      source: 'manual',
      statusBayar: statusBayar,
      caraBayar: tunai ? 'tunai' : 'utang',
      sisaHutang: sisaHutang,
      dibayar: dibayarAwal,
      journalId: journalId,
      createdAt: ts,
    })
    await withTimeout(batch.commit(), WRITE_TIMEOUT_MS, 'Catat belanja')
  },

  updateStockNote: async (docId, { supplier, supplierId, items, total }) => {
    requireOnline()
    assertAdmin()
    const totalBaru = Math.round(total)
    const cleanSupplier = String(supplier || '').replace(/[<>]/g, '').trim()
    if (!cleanSupplier) throw new Error('Supplier tidak boleh kosong')
    if (!items || !items.length) throw new Error('Tambahkan minimal satu barang')
    if (!totalBaru) throw new Error('Total belanja harus lebih dari Rp0')
    const db = getDb()
    const paySnap = await getDocs(
      query(collection(db, 'supplier_payments'), where('noteId', '==', docId)),
    )
    await withTimeout(
      runTransaction(db, async (t) => {
        const noteRef = doc(db, 'stock_notes', docId)
        const snap = await t.get(noteRef)
        if (!snap.exists()) throw new Error('Catatan tidak ditemukan')
        const old = snap.data() || {}
        // A4 (lapis kedua): belanja stok tidak bisa diubah — ubah total/barang
        // tanpa penyesuaian stok akan merusak stok produk. Batalkan lalu
        // input ulang (Q5); lapis UI menyembunyikan tombol Ubah-nya.
        if (String(old.source || '') === 'belanja_stok')
          throw new Error('Belanja stok tidak bisa diubah — batalkan lalu input ulang')
        const oldTotal = Math.round(Number(old.total) || 0)
        const oldStatus = old.statusBayar === 'utang' ? 'utang' : 'lunas'
        const oldDibayar = Math.round(
          Number(old.dibayar ?? (oldStatus === 'utang' ? 0 : oldTotal)) || 0,
        )
        const paidLater = paySnap.docs.map((d) =>
          Math.round(Number((d.data() || {}).amount) || 0),
        )
        // A1: paySnap mencakup SEMUA baris payment note ini — dibayar-awal
        // (ditulis bersama catatan di saveRestock/addManualPurchaseNote) +
        // tiap cicilan — jadi Σ baris = total yang sudah dibayar. Rumus lama
        // oldDibayar + Σ baris menghitung dibayar-awal DUA kali.
        const alreadyPaid = sudahDibayarSaatUbah(oldDibayar, paidLater)
        if (totalBaru < alreadyPaid)
          throw new Error('Total baru lebih kecil dari yang sudah dibayar')
        const legacy = isLegacyNote({
          journalId: old.journalId ? String(old.journalId) : null,
          statusBayar: oldStatus,
          supplierId: old.supplierId ? String(old.supplierId) : null,
        })
        const agenBerubah =
          cleanSupplier !== String(old.supplier || '') ||
          (supplierId || null) !== (old.supplierId || null)
        if (!legacy && agenBerubah && alreadyPaid > 0)
          throw new Error(
            'Agen tidak bisa diubah — catatan ini sudah ada pembayaran. Hapus lalu buat ulang bila agennya salah.',
          )
        const patch: DocumentData = {
          supplier: cleanSupplier,
          supplierId: supplierId || null,
          items: items.map((it) => ({
            name: String(it.name),
            qty: String(it.qty),
            ...(it.productId ? { productId: String(it.productId) } : {}),
            ...(Number(it.qtyPcs) > 0 ? { qtyPcs: Math.round(Number(it.qtyPcs)) } : {}),
            ...(Number(it.oldCost) > 0 ? { oldCost: Math.round(Number(it.oldCost)) } : {}),
            ...(Number(it.oldPrice) > 0 ? { oldPrice: Math.round(Number(it.oldPrice)) } : {}),
          })),
          total: totalBaru,
          updatedAt: serverTimestamp(),
        }
        if (!legacy && oldStatus === 'lunas' && old.journalId) {
          t.delete(doc(db, 'journal', String(old.journalId)))
          const jref = doc(collection(db, 'journal'))
          t.set(jref, {
            type: 'pengeluaran',
            category: 'kulakan',
            amount: totalBaru,
            note:
              String(old.source || '') === 'belanja_stok'
                ? 'Kulakan · Belanja Stok'
                : 'Kulakan · Catatan manual',
            refId: cleanSupplier,
            method: 'Kas',
            profit: 0,
            itemCount: 0,
            createdAt: serverTimestamp(),
          })
          patch.journalId = jref.id
          patch.dibayar = totalBaru
          patch.sisaHutang = 0
          sesuaikanModal(t, db, oldTotal - totalBaru, serverTimestamp())
        } else if (oldStatus === 'utang') {
          patch.sisaHutang = totalBaru - alreadyPaid
          patch.statusBayar = statusBayarDariSisa(patch.sisaHutang)
          patch.dibayar = oldDibayar
        } else if (!legacy && oldStatus === 'lunas' && !old.journalId) {
          // A1: lunas lewat cicilan (statusBayar lunas, journalId null, ada
          // supplierId). Total baru yang lebih besar dari yang sudah dibayar
          // membuka hutang lagi. Modal/jurnal TIDAK disentuh — sama seperti
          // cabang utang: kas sudah dihitung saat dibayar-awal/cicilan,
          // selisih total = hutang baru, bukan kas. Field `dibayar` tetap
          // dibayar-awal (artinya tak berubah); invarian total = Σ payment +
          // sisaHutang terjaga karena alreadyPaid = Σ baris payment.
          // Catatan legacy (lunas, tanpa journalId, tanpa supplierId) tetap
          // jatuh lewat semua cabang — sengaja, di luar lingkup A1.
          patch.sisaHutang = totalBaru - alreadyPaid
          patch.statusBayar = statusBayarDariSisa(patch.sisaHutang)
          patch.dibayar = oldDibayar
        }
        if ((old.supplierId || null) !== (supplierId || null)) {
          paySnap.docs.forEach((d) => t.update(d.ref, { supplierId: supplierId || '' }))
        }
        t.update(noteRef, patch)
      }),
      WRITE_TIMEOUT_MS,
      'Ubah catatan',
    )
  },

  deleteStockNote: async (docId) => {
    requireOnline()
    assertAdmin()
    const db = getDb()
    const paySnap = await getDocs(
      query(collection(db, 'supplier_payments'), where('noteId', '==', docId)),
    )
    await withTimeout(
      runTransaction(db, async (t) => {
        const noteRef = doc(db, 'stock_notes', docId)
        const snap = await t.get(noteRef)
        if (!snap.exists()) throw new Error('Catatan tidak ditemukan')
        const old = snap.data() || {}
        const oldTotal = Math.round(Number(old.total) || 0)
        const oldStatus = old.statusBayar === 'utang' ? 'utang' : 'lunas'
        const oldSisa =
          oldStatus === 'utang'
            ? Math.max(
                0,
                Math.round(Number(old.sisaHutang ?? oldTotal - (Number(old.dibayar) || 0)) || 0),
              )
            : 0
        const blokir = alasanBlokirHapus({
          statusBayar: oldStatus,
          sisaHutang: oldSisa,
          total: oldTotal,
        })
        if (blokir) throw new Error(blokir)
        paySnap.docs.forEach((d) => {
          const pd = d.data() || {}
          if (pd.journalId) t.delete(doc(db, 'journal', String(pd.journalId)))
          t.delete(d.ref)
        })
        if (oldStatus === 'lunas' && old.journalId) {
          t.delete(doc(db, 'journal', String(old.journalId)))
        }
        const legacy = isLegacyNote({
          journalId: old.journalId ? String(old.journalId) : null,
          statusBayar: oldStatus,
          supplierId: old.supplierId ? String(old.supplierId) : null,
        })
        const dibayarKembali = oldTotal - oldSisa
        if (!legacy && dibayarKembali > 0)
          sesuaikanModal(t, db, dibayarKembali, serverTimestamp())
        t.delete(noteRef)
      }),
      WRITE_TIMEOUT_MS,
      'Hapus catatan',
    )
  },

  cancelStockNote: async (docId) => {
    requireOnline()
    assertAdmin()
    const db = getDb()
    const paySnap = await getDocs(
      query(collection(db, 'supplier_payments'), where('noteId', '==', docId)),
    )
    const prodSnap = await getDocs(query(collection(db, 'products'), limit(500)))
    const byName = new Map<string, { id: string; count: number }>()
    prodSnap.docs.forEach((d) => {
      const name = String((d.data() || {}).name || '')
        .toLocaleLowerCase('id-ID')
        .trim()
      if (!name) return
      const e = byName.get(name)
      if (e) e.count += 1
      else byName.set(name, { id: d.id, count: 1 })
    })
    const skipped: string[] = []
    await withTimeout(
      runTransaction(db, async (t) => {
        const noteRef = doc(db, 'stock_notes', docId)
        const snap = await t.get(noteRef)
        if (!snap.exists()) throw new Error('Catatan tidak ditemukan')
        const old = snap.data() || {}
        const oldTotal = Math.round(Number(old.total) || 0)
        const oldStatus = old.statusBayar === 'utang' ? 'utang' : 'lunas'
        const oldSisa =
          oldStatus === 'utang'
            ? Math.max(
                0,
                Math.round(Number(old.sisaHutang ?? oldTotal - (Number(old.dibayar) || 0)) || 0),
              )
            : 0
        const blokir = alasanBlokirHapus({
          statusBayar: oldStatus,
          sisaHutang: oldSisa,
          total: oldTotal,
        })
        if (blokir) throw new Error(blokir)
        const items: DocumentData[] = Array.isArray(old.items) ? old.items : []
        for (const it of items) {
          const qtyPcs =
            Math.round(Number(it.qtyPcs) || 0) || qtyPcsDariTeks(it.qty)
          if (!qtyPcs) {
            skipped.push(String(it.name || 'Barang'))
            continue
          }
          let productId = it.productId ? String(it.productId) : ''
          if (!productId) {
            const match = byName.get(
              String(it.name || '').toLocaleLowerCase('id-ID').trim(),
            )
            if (match && match.count === 1) productId = match.id
            else {
              skipped.push(String(it.name || 'Barang'))
              continue
            }
          }
          const pref = doc(db, 'products', productId)
          const psnap = await t.get(pref)
          if (!psnap.exists()) {
            skipped.push(String(it.name || 'Barang'))
            continue
          }
          const stokLama = Math.max(0, Number((psnap.data() || {}).stock) || 0)
          const patch: DocumentData = {
            stock: Math.max(0, stokLama - qtyPcs),
            updatedAt: serverTimestamp(),
          }
          if (Number(it.oldCost) > 0) patch.costPrice = Math.round(Number(it.oldCost))
          if (Number(it.oldPrice) > 0) patch.price = Math.round(Number(it.oldPrice))
          t.update(pref, patch)
        }
        paySnap.docs.forEach((d) => {
          const pd = d.data() || {}
          if (pd.journalId) t.delete(doc(db, 'journal', String(pd.journalId)))
          t.delete(d.ref)
        })
        if (oldStatus === 'lunas' && old.journalId) {
          t.delete(doc(db, 'journal', String(old.journalId)))
        }
        const legacy = isLegacyNote({
          journalId: old.journalId ? String(old.journalId) : null,
          statusBayar: oldStatus,
          supplierId: old.supplierId ? String(old.supplierId) : null,
        })
        const dibayarKembali = oldTotal - oldSisa
        if (!legacy && dibayarKembali > 0)
          sesuaikanModal(t, db, dibayarKembali, serverTimestamp())
        t.delete(noteRef)
      }),
      WRITE_TIMEOUT_MS,
      'Batalkan belanja stok',
    )
    return { skippedStock: [...new Set(skipped)] }
  },

  loadStockNotes: async (dateStr) => {
    requireOnline()
    assertAdmin()
    const db = getDb()
    let q = query(collection(db, 'stock_notes'), orderBy('date', 'desc'))
    if (dateStr) q = query(collection(db, 'stock_notes'), where('date', '==', dateStr), orderBy('date', 'desc'))
    else q = query(collection(db, 'stock_notes'), orderBy('date', 'desc'), limit(50))
    const snap = await getDocs(q)
    const grouped: Record<string, StockNote[]> = {}
    snap.docs.forEach((d) => {
      const note = mapStockNote(d)
      ;(grouped[note.date] = grouped[note.date] || []).push(note)
    })
    set({ purchaseNotes: grouped })
    return Object.values(grouped).flat().length
  },

  loadKulakanData: async () => {
    requireOnline()
    assertAdmin()
    const db = getDb()
    const [notesSnap, paySnap] = await Promise.all([
      getDocs(query(collection(db, 'stock_notes'), orderBy('date', 'desc'), limit(500))),
      getDocs(
        query(collection(db, 'supplier_payments'), orderBy('createdAt', 'desc'), limit(500)),
      ),
    ])
    set({
      allPurchaseNotes: notesSnap.docs.map((d) => mapStockNote(d)),
      allSupplierPayments: paySnap.docs.map((d) => mapSupplierPayment(d)),
    })
    return notesSnap.size
  },

  addSupplier: async ({ name, phone, note }) => {
    requireOnline()
    assertAdmin()
    const cleanName = String(name || '').replace(/[<>]/g, '').trim()
    if (!cleanName) throw new Error('Isi nama agen')
    const ts = serverTimestamp()
    const ref = await withTimeout(
      addDoc(collection(getDb(), 'suppliers'), {
        name: cleanName,
        phone: String(phone || '').replace(/[<>]/g, '').trim().slice(0, 20),
        note: String(note || '').replace(/[<>]/g, '').trim().slice(0, 200),
        createdAt: ts,
        updatedAt: ts,
      }),
      WRITE_TIMEOUT_MS,
      'Tambah agen',
    )
    return ref.id
  },

  updateSupplier: async (id, { name, phone, note }) => {
    requireOnline()
    assertAdmin()
    const cleanName = String(name || '').replace(/[<>]/g, '').trim()
    if (!cleanName) throw new Error('Isi nama agen')
    await withTimeout(
      updateDoc(doc(getDb(), 'suppliers', id), {
        name: cleanName,
        phone: String(phone || '').replace(/[<>]/g, '').trim().slice(0, 20),
        note: String(note || '').replace(/[<>]/g, '').trim().slice(0, 200),
        updatedAt: serverTimestamp(),
      }),
      WRITE_TIMEOUT_MS,
      'Ubah agen',
    )
  },

  deleteSupplier: async (id) => {
    requireOnline()
    assertAdmin()
    const db = getDb()
    const notesSnap = await getDocs(
      query(collection(db, 'stock_notes'), where('supplierId', '==', id), limit(500)),
    )
    const sisaHutang = notesSnap.docs.reduce(
      (s, d) => s + Math.max(0, Math.round(Number((d.data() || {}).sisaHutang) || 0)),
      0,
    )
    if (sisaHutang > 0)
      throw new Error(
        'Agen masih punya sisa hutang ' +
          money(sisaHutang) +
          ' — lunasi dulu sebelum dihapus',
      )
    await withTimeout(
      deleteDoc(doc(db, 'suppliers', id)),
      WRITE_TIMEOUT_MS,
      'Hapus agen',
    )
  },

  payDebt: async ({ noteId, amount, date }) => {
    requireOnline()
    assertAdmin()
    const jumlah = Math.round(amount)
    if (!jumlah || jumlah <= 0) throw new Error('Isi jumlah pembayaran')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || '')))
      throw new Error('Tanggal bayar tidak valid')
    await recordPaymentTx(getDb(), noteId, jumlah, String(date))
  },

  payAllDebts: async (supplierId) => {
    requireOnline()
    assertAdmin()
    const db = getDb()
    const snap = await getDocs(
      query(
        collection(db, 'stock_notes'),
        where('supplierId', '==', supplierId),
        where('statusBayar', '==', 'utang'),
      ),
    )
    const open = snap.docs.filter(
      (d) => Math.round(Number((d.data() || {}).sisaHutang) || 0) > 0,
    )
    if (!open.length) throw new Error('Tidak ada hutang ke agen ini')
    let total = 0
    for (const d of open) {
      const sisa = Math.round(Number((d.data() || {}).sisaHutang) || 0)
      await recordPaymentTx(db, d.id, sisa, todayKeyJakarta())
      total += sisa
    }
    return { count: open.length, total: total }
  },
}))
