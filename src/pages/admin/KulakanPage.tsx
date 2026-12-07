import { useEffect, useMemo, useState } from 'react'
import { useAdminBoot } from '../../features/admin/useAdminBoot'
import { useProductsStore } from '../../stores/products'
import { useLocalAdminStore } from '../../features/admin/localAdmin'
import { money, numericValue, formatPurchaseDate } from '../../lib/format'
import { todayKeyJakarta } from '../../lib/firestore'
import {
  sisaHutangSetelahBayar,
  tagBayar,
  totalAgen,
  validasiPembayaran,
} from '../../lib/kulakan'
import { Icon, Sheet, SheetHeader, toast } from '../../components/ui'
import AdminNav from '../../components/AdminNav'
import CatatanBelanjaView from './NotesPage'
import { StockShoppingView } from './StockShoppingPage'
import type { StockNote, Supplier, SupplierPayment } from '../../types'

type TabId = 'agen' | 'belanja' | 'stok'

function oldestOpenNote(notes: StockNote[]): StockNote | null {
  const open = notes
    .filter((n) => n.sisaHutang > 0)
    .sort((a, b) => a.date.localeCompare(b.date))
  return open[0] || null
}

interface LedgerRow {
  key: string
  date: string
  label: string
  amount: number
  kind: 'belanja' | 'bayar'
  tag?: string
}

function buildLedger(notes: StockNote[], payments: SupplierPayment[]): LedgerRow[] {
  const rows: LedgerRow[] = []
  notes.forEach((n) =>
    rows.push({
      key: 'n-' + n.id,
      date: n.date,
      label:
        (n.source === 'belanja_stok' ? 'Belanja Stok' : 'Catatan Belanja') +
        ' · ' +
        n.items.length +
        ' jenis barang',
      amount: n.total,
      kind: 'belanja',
      tag: tagBayar(n),
    }),
  )
  payments.forEach((p) =>
    rows.push({
      key: 'p-' + p.id,
      date: p.date,
      label: 'Bayar hutang',
      amount: -p.amount,
      kind: 'bayar',
    }),
  )
  return rows.sort((a, b) => b.date.localeCompare(a.date))
}

export default function KulakanPage() {
  useAdminBoot()

  const products = useProductsStore((s) => s.products)
  const suppliers = useLocalAdminStore((s) => s.suppliers)
  const allPurchaseNotes = useLocalAdminStore((s) => s.allPurchaseNotes)
  const allSupplierPayments = useLocalAdminStore((s) => s.allSupplierPayments)
  const subscribeSuppliers = useLocalAdminStore((s) => s.subscribeSuppliers)
  const loadKulakanData = useLocalAdminStore((s) => s.loadKulakanData)
  const payAllDebts = useLocalAdminStore((s) => s.payAllDebts)

  const [tab, setTab] = useState<TabId>('agen')
  const [search, setSearch] = useState('')
  const [supplierForm, setSupplierForm] = useState<Supplier | 'baru' | null>(null)
  const [detailSupplier, setDetailSupplier] = useState<Supplier | null>(null)
  const [payNote, setPayNote] = useState<StockNote | null>(null)

  useEffect(() => {
    const unsub = subscribeSuppliers()
    loadKulakanData().catch(() => {})
    return unsub
  }, [subscribeSuppliers, loadKulakanData])

  const refresh = () => {
    loadKulakanData().catch(() => {})
  }

  const stockValue = useMemo(
    () => products.reduce((s, p) => s + (p.stock || 0) * (p.cost || 0), 0),
    [products],
  )

  const [monthKey, setMonthKey] = useState(todayKeyJakarta().slice(0, 7))
  const shiftMonth = (delta: number) => {
    const parts = monthKey.split('-')
    const d = new Date(Number(parts[0]), Number(parts[1]) - 1 + delta, 1)
    setMonthKey(
      d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'),
    )
  }
  const monthLabel = (() => {
    const parts = monthKey.split('-')
    const names = [
      'Januari',
      'Februari',
      'Maret',
      'April',
      'Mei',
      'Juni',
      'Juli',
      'Agustus',
      'September',
      'Oktober',
      'November',
      'Desember',
    ]
    return (names[Number(parts[1]) - 1] || '') + ' ' + (parts[0] || '')
  })()
  const monthTotal = useMemo(
    () =>
      allPurchaseNotes
        .filter((n) => n.date.startsWith(monthKey))
        .reduce((s, n) => s + n.total, 0),
    [allPurchaseNotes, monthKey],
  )
  const totalDebt = useMemo(
    () => allPurchaseNotes.reduce((s, n) => s + n.sisaHutang, 0),
    [allPurchaseNotes],
  )

  const filteredSuppliers = useMemo(() => {
    const q = search.toLocaleLowerCase('id-ID').trim()
    if (!q) return suppliers
    return suppliers.filter(
      (s) =>
        s.name.toLocaleLowerCase('id-ID').includes(q) ||
        s.phone.toLocaleLowerCase('id-ID').includes(q),
    )
  }, [suppliers, search])

  const handlePayNote = (note: StockNote) => {
    setDetailSupplier(null)
    setPayNote(note)
  }

  return (
    <div className="admin-screen">
      <div className="subview admin-note-page active">
        <div className="admin-page-head">
          <span>
            <small>Agen · Catatan Belanja · Belanja Stok</small>
            <h2>Kulakan</h2>
          </span>
        </div>
        <section className="capital-card stock-value-card" aria-label="Ringkasan kulakan">
          <div className="capital-head">
            <span>
              <small>TOTAL KULAKAN · {monthLabel.toUpperCase()}</small>
              <b>{money(monthTotal)}</b>
            </span>
            <span className="month-nav">
              <button type="button" aria-label="Bulan sebelumnya" onClick={() => shiftMonth(-1)}>
                ‹
              </button>
              <button type="button" aria-label="Bulan berikutnya" onClick={() => shiftMonth(1)}>
                ›
              </button>
            </span>
          </div>
          <div className="kulakan-summary">
            <div>
              <small>SISA HUTANG SEMUA AGEN</small>
              <b>{money(totalDebt)}</b>
            </div>
            <div>
              <small>NILAI STOK DI RAK (MODAL)</small>
              <b>{money(stockValue)}</b>
            </div>
          </div>
        </section>
        <div className="segmented three" role="tablist" aria-label="Bagian kulakan">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'agen'}
            className={tab === 'agen' ? 'active' : ''}
            onClick={() => setTab('agen')}
          >
            Agen
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'belanja'}
            className={tab === 'belanja' ? 'active' : ''}
            onClick={() => setTab('belanja')}
          >
            Catatan Belanja
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'stok'}
            className={tab === 'stok' ? 'active' : ''}
            onClick={() => setTab('stok')}
          >
            Belanja Stok
          </button>
        </div>

        {tab === 'agen' ? (
          <div>
            <div className="kulakan-agen-head">
              <input
                placeholder="Cari agen…"
                aria-label="Cari agen"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <button className="add-product-btn" onClick={() => setSupplierForm('baru')}>
                ＋ Agen
              </button>
            </div>
            {filteredSuppliers.length ? (
              <div className="supplier-list">
                {filteredSuppliers.map((s) => (
                  <SupplierCard
                    key={s.id}
                    supplier={s}
                    notes={allPurchaseNotes.filter((n) => n.supplierId === s.id)}
                    payments={allSupplierPayments.filter((p) => p.supplierId === s.id)}
                    onDetail={() => setDetailSupplier(s)}
                    onPay={() => {
                      const note = oldestOpenNote(
                        allPurchaseNotes.filter((n) => n.supplierId === s.id),
                      )
                      if (note) setPayNote(note)
                    }}
                  />
                ))}
              </div>
            ) : (
              <div className="purchase-empty">
                {suppliers.length
                  ? 'Tidak ada agen yang cocok.'
                  : 'Belum ada agen. Tambah agen dulu sebelum mencatat belanja.'}
              </div>
            )}
          </div>
        ) : null}

        {tab === 'belanja' ? (
          <CatatanBelanjaView
            onAddSupplier={() => setSupplierForm('baru')}
            onPayNote={handlePayNote}
            onSaved={refresh}
          />
        ) : null}

        {tab === 'stok' ? (
          <StockShoppingView
            onAddSupplier={() => setSupplierForm('baru')}
            onSaved={() => {
              refresh()
              setTab('belanja')
            }}
          />
        ) : null}
      </div>
      <AdminNav />
      <SupplierFormSheet
        key={supplierForm === 'baru' ? 'baru' : supplierForm ? supplierForm.id : 'tutup'}
        editing={supplierForm}
        onClose={() => setSupplierForm(null)}
        onSaved={refresh}
      />
      <SupplierDetailSheet
        key={detailSupplier ? detailSupplier.id : 'tutup'}
        supplier={detailSupplier}
        notes={
          detailSupplier
            ? allPurchaseNotes.filter((n) => n.supplierId === detailSupplier.id)
            : []
        }
        payments={
          detailSupplier
            ? allSupplierPayments.filter((p) => p.supplierId === detailSupplier.id)
            : []
        }
        onClose={() => setDetailSupplier(null)}
        onEdit={(s) => {
          setDetailSupplier(null)
          setSupplierForm(s)
        }}
        onPayNote={handlePayNote}
        onPayAll={async (s) => {
          try {
            const r = await payAllDebts(s.id)
            refresh()
            toast(
              'Hutang ' + s.name + ' lunas · ' + r.count + ' catatan · ' + money(r.total),
            )
          } catch (error: unknown) {
            const e = error as { code?: string; message?: string }
            if (!e || e.code !== 'OFFLINE')
              toast(e && e.message ? e.message : 'Pelunasan gagal')
          }
        }}
      />
      <PayDebtSheet
        key={payNote ? payNote.id : 'tutup'}
        note={payNote}
        onClose={() => setPayNote(null)}
        onPaid={() => {
          refresh()
          setPayNote(null)
        }}
      />
    </div>
  )
}

function SupplierCard({
  supplier,
  notes,
  payments,
  onDetail,
  onPay,
}: {
  supplier: Supplier
  notes: StockNote[]
  payments: SupplierPayment[]
  onDetail: () => void
  onPay: () => void
}) {
  const t = totalAgen(notes, payments)
  return (
    <article className="supplier-card">
      <header>
        <div>
          <h3>{supplier.name}</h3>
          <small>{supplier.phone || 'Tanpa nomor HP'}</small>
        </div>
        <span className={'source-pill ' + (t.sisaHutang > 0 ? 'debt' : 'paid')}>
          {t.sisaHutang > 0 ? 'HUTANG ' + money(t.sisaHutang) : 'LUNAS'}
        </span>
      </header>
      <div className="supplier-totals">
        <div>
          <small>Total Belanja</small>
          <b>{money(t.totalBelanja)}</b>
        </div>
        <div>
          <small>Sudah Dibayar</small>
          <b>{money(t.sudahDibayar)}</b>
        </div>
        <div>
          <small>Sisa Hutang</small>
          <b>{money(t.sisaHutang)}</b>
        </div>
      </div>
      <div className="supplier-actions">
        <button className="back" onClick={onDetail}>
          Lihat Buku Agen
        </button>
        <button className="primary" disabled={t.sisaHutang <= 0} onClick={onPay}>
          Bayar Hutang
        </button>
      </div>
    </article>
  )
}

function SupplierFormSheet({
  editing,
  onClose,
  onSaved,
}: {
  editing: Supplier | 'baru' | null
  onClose: () => void
  onSaved: () => void
}) {
  const addSupplier = useLocalAdminStore((s) => s.addSupplier)
  const updateSupplier = useLocalAdminStore((s) => s.updateSupplier)
  const deleteSupplier = useLocalAdminStore((s) => s.deleteSupplier)

  const isNew = editing === 'baru'
  const [name, setName] = useState(isNew ? '' : editing?.name ?? '')
  const [phone, setPhone] = useState(isNew ? '' : editing?.phone ?? '')
  const [note, setNote] = useState(isNew ? '' : editing?.note ?? '')
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)

  if (!editing) return null

  const save = () => {
    const cleanName = name.replace(/[<>]/g, '').trim()
    const cleanPhone = phone.replace(/[<>]/g, '').trim()
    if (!cleanName) {
      toast('Isi nama agen')
      return
    }
    if (!cleanPhone) {
      toast('Isi nomor HP agen')
      return
    }
    setBusy(true)
    const done = isNew
      ? addSupplier({ name: cleanName, phone: cleanPhone, note })
      : updateSupplier(editing.id, { name: cleanName, phone: cleanPhone, note })
    done
      .then(() => {
        onSaved()
        onClose()
        toast(isNew ? 'Agen ditambahkan' : 'Agen diperbarui')
      })
      .catch((error: unknown) => {
        const e = error as { code?: string; message?: string }
        if (!e || e.code !== 'OFFLINE') toast(e && e.message ? e.message : 'Simpan agen gagal')
      })
      .finally(() => setBusy(false))
  }

  const remove = () => {
    if (isNew) return
    setBusy(true)
    deleteSupplier(editing.id)
      .then(() => {
        onSaved()
        onClose()
        toast('Agen dihapus')
      })
      .catch((error: unknown) => {
        const e = error as { code?: string; message?: string }
        if (!e || e.code !== 'OFFLINE') toast(e && e.message ? e.message : 'Hapus agen gagal')
      })
      .finally(() => setBusy(false))
  }

  return (
    <Sheet open={editing !== null} onClose={onClose} sheetClassName="sheet feature-sheet">
      <SheetHeader
        kicker={isNew ? 'Daftar agen' : 'Ubah agen'}
        title={isNew ? 'Tambah Agen Baru' : 'Ubah Agen'}
        onClose={onClose}
      />
      <div className="form-stack">
        <label htmlFor="supplierNameInput">Nama agen</label>
        <input
          id="supplierNameInput"
          placeholder="Contoh: CV Sembako Makmur"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <label htmlFor="supplierPhoneInput">Nomor HP / WA</label>
        <input
          id="supplierPhoneInput"
          inputMode="tel"
          placeholder="Contoh: 0812-3456-7890"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
        />
        <label htmlFor="supplierNoteInput">Catatan (opsional)</label>
        <textarea
          id="supplierNoteInput"
          placeholder="Contoh: antar tiap Senin"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>
      {!isNew && confirmDelete ? (
        <div className="purchase-archive-note">
          <Icon name="alert" />
          <span>
            Yakin hapus agen ini? Agen yang masih punya sisa hutang tidak bisa dihapus —
            lunasi dulu. Riwayat belanja yang sudah lunas tetap tersimpan.
          </span>
        </div>
      ) : null}
      <div className="purchase-edit-actions">
        {!isNew ? (
          <button
            className="delete-note"
            disabled={busy}
            onClick={() => {
              if (confirmDelete) remove()
              else setConfirmDelete(true)
            }}
          >
            <Icon name="trash" />
            {confirmDelete ? 'Yakin, Hapus' : 'Hapus'}
          </button>
        ) : (
          <button className="back" onClick={onClose}>
            Batal
          </button>
        )}
        <button className="primary" disabled={busy} onClick={save}>
          {busy ? 'Menyimpan…' : isNew ? 'Simpan Agen' : 'Simpan Perubahan'}
        </button>
      </div>
    </Sheet>
  )
}

function SupplierDetailSheet({
  supplier,
  notes,
  payments,
  onClose,
  onEdit,
  onPayNote,
  onPayAll,
}: {
  supplier: Supplier | null
  notes: StockNote[]
  payments: SupplierPayment[]
  onClose: () => void
  onEdit: (s: Supplier) => void
  onPayNote: (note: StockNote) => void
  onPayAll: (s: Supplier) => void
}) {
  const [confirmPayAll, setConfirmPayAll] = useState(false)

  if (!supplier) return null
  const t = totalAgen(notes, payments)
  const rows = buildLedger(notes, payments)
  const openNotes = notes.filter((n) => n.sisaHutang > 0)

  return (
    <Sheet open={supplier !== null} onClose={onClose} sheetClassName="sheet feature-sheet">
      <div className="sheet-top">
        <div>
          <small className="page-kicker">Buku Agen</small>
          <h2>{supplier.name}</h2>
        </div>
        <button className="sheet-close" onClick={onClose} aria-label="Tutup buku agen">
          ×
        </button>
      </div>
      <small className="service-note">
        {supplier.phone || 'Tanpa nomor HP'}
        {supplier.note ? ' · ' + supplier.note : ''}
      </small>
      <div className="supplier-totals">
        <div>
          <small>Total Belanja</small>
          <b>{money(t.totalBelanja)}</b>
        </div>
        <div>
          <small>Sudah Dibayar</small>
          <b>{money(t.sudahDibayar)}</b>
        </div>
        <div>
          <small>Sisa Hutang</small>
          <b>{money(t.sisaHutang)}</b>
        </div>
      </div>
      <div className="purchase-detail-list">
        {rows.length ? (
          rows.map((r) => (
            <div className="purchase-detail-row" key={r.key}>
              <span>
                <b>{r.label}</b>
                <small className="service-note" style={{ display: 'block' }}>
                  {formatPurchaseDate(r.date)}
                  {r.tag ? ' · ' + r.tag : ''}
                </small>
              </span>
              <span className={r.kind === 'bayar' ? 'ledger-pay' : undefined}>
                {r.amount < 0 ? '−' : ''}
                {money(Math.abs(r.amount))}
              </span>
            </div>
          ))
        ) : (
          <div className="purchase-empty">Belum ada pembelian dari agen ini.</div>
        )}
      </div>
      {openNotes.length ? (
        <div className="purchase-detail-list">
          {openNotes.map((n) => (
            <div className="purchase-detail-row" key={'pay-' + n.id}>
              <span>
                <b>
                  Hutang · {formatPurchaseDate(n.date)} · {money(n.total)}
                </b>
                <small className="service-note" style={{ display: 'block' }}>
                  Sisa {money(n.sisaHutang)}
                </small>
              </span>
              <button
                type="button"
                className="pay-note-btn"
                onClick={() => onPayNote(n)}
              >
                Bayar
              </button>
            </div>
          ))}
        </div>
      ) : null}
      <div className="purchase-edit-actions">
        <button className="back" onClick={() => onEdit(supplier)}>
          Ubah Agen
        </button>
        <button
          className="primary"
          disabled={t.sisaHutang <= 0}
          onClick={() => {
            if (confirmPayAll) {
              setConfirmPayAll(false)
              onPayAll(supplier)
            } else {
              setConfirmPayAll(true)
            }
          }}
        >
          {confirmPayAll
            ? 'Yakin, Lunasi ' + money(t.sisaHutang)
            : 'Lunasi Semua Hutang'}
        </button>
      </div>
    </Sheet>
  )
}

function PayDebtSheet({
  note,
  onClose,
  onPaid,
}: {
  note: StockNote | null
  onClose: () => void
  onPaid: () => void
}) {
  const payDebt = useLocalAdminStore((s) => s.payDebt)

  const [date, setDate] = useState(todayKeyJakarta())
  const [amountText, setAmountText] = useState('')
  const [busy, setBusy] = useState(false)

  if (!note) return null
  const amount = numericValue(amountText)
  const check = validasiPembayaran(note.sisaHutang, amount)
  const sisaSetelah = sisaHutangSetelahBayar(note.sisaHutang, amount)

  const submit = () => {
    if (!check.ok) {
      toast(check.pesan)
      return
    }
    setBusy(true)
    payDebt({ noteId: note.id, amount, date })
      .then(() => {
        onPaid()
        toast(
          sisaSetelah === 0
            ? 'Hutang lunas · kas & Pembukuan diperbarui'
            : 'Pembayaran dicatat · sisa hutang ' + money(sisaSetelah),
        )
      })
      .catch((error: unknown) => {
        const e = error as { code?: string; message?: string }
        if (!e || e.code !== 'OFFLINE')
          toast(e && e.message ? e.message : 'Pembayaran gagal')
      })
      .finally(() => setBusy(false))
  }

  return (
    <Sheet open={note !== null} onClose={onClose} sheetClassName="sheet feature-sheet">
      <SheetHeader kicker="Bayar hutang" title={note.supplier} onClose={onClose} />
      <div className="purchase-detail-list">
        <div className="purchase-detail-row">
          <b>Belanja {formatPurchaseDate(note.date)}</b>
          <span>{money(note.total)}</span>
        </div>
        <div className="purchase-detail-row">
          <b>Sisa hutang</b>
          <span>{money(note.sisaHutang)}</span>
        </div>
      </div>
      <div className="form-stack">
        <label htmlFor="payDebtDate">Tanggal bayar</label>
        <input
          id="payDebtDate"
          type="date"
          value={date}
          onChange={(e) => {
            if (e.target.value) setDate(e.target.value)
          }}
        />
        <label htmlFor="payDebtAmount">Jumlah dibayar</label>
        <input
          id="payDebtAmount"
          inputMode="numeric"
          placeholder="Contoh: 500.000"
          value={amountText}
          onChange={(e) => setAmountText(e.target.value.replace(/[^\d]/g, ''))}
        />
        {amount > 0 ? (
          <small className="service-note">
            Sisa setelah bayar: {money(sisaSetelah)}
            {sisaSetelah === 0 ? ' · hutang lunas' : ''}
          </small>
        ) : (
          <small className="service-note">
            Bayar lunas sekaligus atau cicil sebagian — tanggal dan jumlah tercatat.
          </small>
        )}
      </div>
      <div className="purchase-edit-actions">
        <button
          className="back"
          onClick={() => setAmountText(String(note.sisaHutang))}
        >
          Bayar Lunas
        </button>
        <button className="primary" disabled={busy} onClick={submit}>
          {busy ? 'Mencatat…' : 'Catat Pembayaran'}
        </button>
      </div>
    </Sheet>
  )
}
