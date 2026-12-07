import { useEffect, useMemo, useState } from 'react'
import { useAdminBoot } from '../../features/admin/useAdminBoot'
import { useProductsStore } from '../../stores/products'
import {
  useLocalAdminStore,
  purchaseItemParts,
  purchaseItemLabel,
  shiftDateKey,
} from '../../features/admin/localAdmin'
import { money, numericValue, formatPurchaseDate } from '../../lib/format'
import { isLegacyNote, tagBayar } from '../../lib/kulakan'
import { Icon, Sheet, toast } from '../../components/ui'
import type { StockNote, Supplier } from '../../types'

export default function CatatanBelanjaView({
  onAddSupplier,
  onPayNote,
  onSaved,
}: {
  onAddSupplier: () => void
  onPayNote: (note: StockNote) => void
  onSaved?: () => void
}) {
  useAdminBoot()

  const products = useProductsStore((s) => s.products)
  const purchaseNotes = useLocalAdminStore((s) => s.purchaseNotes)
  const suppliers = useLocalAdminStore((s) => s.suppliers)
  const activePurchaseDate = useLocalAdminStore((s) => s.activePurchaseDate)
  const setActivePurchaseDate = useLocalAdminStore((s) => s.setActivePurchaseDate)
  const loadStockNotes = useLocalAdminStore((s) => s.loadStockNotes)
  const addManualPurchaseNote = useLocalAdminStore((s) => s.addManualPurchaseNote)

  const [editing, setEditing] = useState<{ date: string; id: string } | null>(null)
  const [supplierId, setSupplierId] = useState('')
  const [caraBayar, setCaraBayar] = useState<'tunai' | 'utang'>('tunai')
  const [dibayarText, setDibayarText] = useState('')
  const [itemsText, setItemsText] = useState('')
  const [totalText, setTotalText] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    loadStockNotes(activePurchaseDate).catch(() => {})
  }, [activePurchaseDate, loadStockNotes])

  const notes = purchaseNotes[activePurchaseDate] || []
  const dayTotal = notes.reduce((s, n) => s + n.total, 0)
  const stockValue = useMemo(
    () => products.reduce((s, p) => s + (p.stock || 0) * (p.cost || 0), 0),
    [products],
  )

  const shift = (days: number) => {
    const next = shiftDateKey(activePurchaseDate, days)
    setActivePurchaseDate(next)
  }

  const addNote = () => {
    const agen = suppliers.find((s) => s.id === supplierId)
    const items = itemsText
      .split(/\n|,/)
      .map((x) => x.replace(/[<>]/g, '').trim())
      .filter(Boolean)
    const total = numericValue(totalText)
    if (!agen || !items.length || !total) {
      toast('Pilih agen, lengkapi daftar barang, dan total')
      return
    }
    const dibayarAwal =
      caraBayar === 'utang' ? Math.min(numericValue(dibayarText), total) : total
    setSaving(true)
    addManualPurchaseNote({
      supplier: agen.name,
      supplierId: agen.id,
      items,
      total,
      caraBayar,
      dibayar: dibayarAwal,
    })
      .then(() => {
        setSupplierId('')
        setCaraBayar('tunai')
        setDibayarText('')
        setItemsText('')
        setTotalText('')
        if (onSaved) onSaved()
        toast(
          caraBayar === 'tunai'
            ? 'Catatan disimpan · kas & Pembukuan diperbarui'
            : 'Catatan disimpan · hutang ' +
                money(total - dibayarAwal) +
                ' tercatat, kas tidak berkurang',
        )
      })
      .catch((error: unknown) => {
        const e = error as { code?: string; message?: string }
        if (!e || e.code !== 'OFFLINE') toast(e && e.message ? e.message : 'Penyimpanan gagal')
      })
      .finally(() => setSaving(false))
  }

  return (
    <div id="noteView" className="subview admin-note-page active">
      <div className="admin-page-head">
        <span>
          <small>Kulakan per tanggal</small>
          <h2>Catatan Belanja</h2>
        </span>
      </div>
      <section className="capital-card stock-value-card" aria-label="Nilai stok">
        <div className="capital-head">
          <span>
            <small>NILAI STOK · MODAL DI RAK</small>
            <b>{money(stockValue)}</b>
          </span>
        </div>
        <small className="capital-note">
          Dihitung dari stok × modal per pcs seluruh produk. Saldo kas dikelola di Pembukuan.
        </small>
      </section>
      <div className="date-nav">
        <button aria-label="Hari sebelumnya" onClick={() => shift(-1)}>
          ‹
        </button>
        <input
          type="date"
          aria-label="Pilih tanggal catatan belanja"
          value={activePurchaseDate}
          onChange={(e) => {
            if (e.target.value) setActivePurchaseDate(e.target.value)
          }}
        />
        <button aria-label="Hari berikutnya" onClick={() => shift(1)}>
          ›
        </button>
        <button
          aria-label="Muat ulang catatan"
          title="Muat ulang"
          onClick={() =>
            loadStockNotes(activePurchaseDate)
              .then((n) => toast(n + ' catatan dimuat'))
              .catch((err: unknown) => {
                const e = err as { code?: string }
                if (!e || e.code !== 'OFFLINE') toast('Gagal memuat')
              })
          }
        >
          ⟳
        </button>
      </div>
      <div className="date-title">
        <b>{formatPurchaseDate(activePurchaseDate)}</b>
        <small>
          {notes.length} catatan · total {money(dayTotal)}
        </small>
      </div>
      <div className="purchase-note-list">
        {notes.length ? (
          notes.map((note) => (
            <article
              className="purchase-note-card"
              key={note.id}
              tabIndex={0}
              role="button"
              aria-label={'Buka catatan ' + note.supplier}
              onClick={() => setEditing({ date: activePurchaseDate, id: note.id })}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  setEditing({ date: activePurchaseDate, id: note.id })
                }
              }}
            >
              <header>
                <div>
                  <h3>{note.supplier}</h3>
                  <small>{note.items.length} jenis barang</small>
                </div>
                <span className="purchase-note-pills">
                  <span className="source-pill">
                    {note.source === 'impor' ? 'Impor' : note.source}
                  </span>
                  <span
                    className={
                      'source-pill ' + (note.statusBayar === 'utang' ? 'debt' : 'paid')
                    }
                  >
                    {tagBayar(note)}
                  </span>
                </span>
              </header>
              <ul>
                {note.items.map((item, i) => (
                  <li key={i}>{purchaseItemLabel(item)}</li>
                ))}
              </ul>
              <footer>
                <span>Total belanja</span>
                <b>{money(note.total)}</b>
              </footer>
              {note.sisaHutang > 0 ? (
                <div className="purchase-note-debt">
                  <span>
                    Sisa hutang <b>{money(note.sisaHutang)}</b>
                  </span>
                  <button
                    type="button"
                    className="pay-note-btn"
                    onClick={(e) => {
                      e.stopPropagation()
                      onPayNote(note)
                    }}
                  >
                    Bayar Hutang
                  </button>
                </div>
              ) : null}
            </article>
          ))
        ) : (
          <div className="purchase-empty">Belum ada catatan belanja pada tanggal ini.</div>
        )}
      </div>
      <div className="purchase-form">
        <b>Tambah catatan</b>
        <div className="form-stack">
          <label htmlFor="purchaseSupplierSelect">Agen</label>
          <select
            id="purchaseSupplierSelect"
            value={supplierId}
            onChange={(e) => {
              if (e.target.value === '__baru__') {
                setSupplierId('')
                onAddSupplier()
                return
              }
              setSupplierId(e.target.value)
            }}
          >
            <option value="">Pilih agen…</option>
            {suppliers.map((s: Supplier) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
            <option value="__baru__">＋ Tambah agen baru…</option>
          </select>
          <label htmlFor="purchaseItemsInput">Barang yang dibeli</label>
          <textarea
            id="purchaseItemsInput"
            placeholder="Satu barang per baris, contoh: Minyak 2 dus"
            value={itemsText}
            onChange={(e) => setItemsText(e.target.value)}
          />
          <label htmlFor="purchaseTotalInput">Total habis</label>
          <input
            id="purchaseTotalInput"
            inputMode="numeric"
            placeholder="Contoh: 725.000"
            value={totalText}
            onChange={(e) => setTotalText(e.target.value.replace(/[^\d]/g, ''))}
          />
          <label>Cara bayar</label>
          <div className="segmented">
            <button
              type="button"
              className={caraBayar === 'tunai' ? 'active' : ''}
              onClick={() => setCaraBayar('tunai')}
            >
              Tunai
            </button>
            <button
              type="button"
              className={caraBayar === 'utang' ? 'active' : ''}
              onClick={() => setCaraBayar('utang')}
            >
              Utang
            </button>
          </div>
          {caraBayar === 'utang' ? (
            <>
              <label htmlFor="purchasePaidInput">Dibayar di awal (opsional)</label>
              <input
                id="purchasePaidInput"
                inputMode="numeric"
                placeholder="0 bila belum dibayar sama sekali"
                value={dibayarText}
                onChange={(e) => setDibayarText(e.target.value.replace(/[^\d]/g, ''))}
              />
              <small className="service-note">
                Tunai: kas berkurang sebesar total dan masuk Pembukuan. Utang: kas belum
                berkurang, yang tercatat hutang ke agen — bisa dilunasi atau dicicil nanti.
              </small>
            </>
          ) : (
            <small className="service-note">
              Tunai: kas berkurang sebesar total dan masuk Pembukuan.
            </small>
          )}
        </div>
        <button className="primary-wide" disabled={saving} onClick={addNote}>
          {saving ? 'Menyimpan…' : 'Simpan Catatan Belanja'}
        </button>
      </div>
      <PurchaseNoteSheet editing={editing} onClose={() => setEditing(null)} onPayNote={onPayNote} onSaved={onSaved} />
    </div>
  )
}

type Mode = 'detail' | 'edit' | 'delete'

function PurchaseNoteSheet({
  editing,
  onClose,
  onPayNote,
  onSaved,
}: {
  editing: { date: string; id: string } | null
  onClose: () => void
  onPayNote: (note: StockNote) => void
  onSaved?: () => void
}) {
  const purchaseNotes = useLocalAdminStore((s) => s.purchaseNotes)
  const suppliers = useLocalAdminStore((s) => s.suppliers)
  const updateStockNote = useLocalAdminStore((s) => s.updateStockNote)
  const deleteStockNote = useLocalAdminStore((s) => s.deleteStockNote)
  const loadStockNotes = useLocalAdminStore((s) => s.loadStockNotes)

  const [mode, setMode] = useState<Mode>('detail')
  const [supplierId, setSupplierId] = useState('')
  const [rows, setRows] = useState<{ name: string; qty: string }[]>([])
  const [totalText, setTotalText] = useState('')
  const [busy, setBusy] = useState(false)

  const note: StockNote | undefined = editing
    ? (purchaseNotes[editing.date] || []).find((n) => n.id === editing.id)
    : undefined

  useEffect(() => {
    if (editing && note) {
      setMode('detail')
      setSupplierId(note.supplierId || '')
      setRows(note.items.map((it) => purchaseItemParts(it)))
      setTotalText(String(note.total))
      setBusy(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing?.id, editing?.date])

  if (!note || !editing) return null

  const legacy = isLegacyNote(note)

  const saveEdit = () => {
    const agen = suppliers.find((s) => s.id === supplierId)
    const items = rows.map((r) => ({
      name: r.name.replace(/[<>]/g, '').trim(),
      qty: r.qty.replace(/[<>]/g, '').trim(),
    }))
    const total = numericValue(totalText)
    if (!agen) {
      toast('Pilih agen dari daftar')
      return
    }
    if (!items.length) {
      toast('Tambahkan minimal satu barang')
      return
    }
    const invalid = items.findIndex((it) => !it.name || !it.qty)
    if (invalid >= 0) {
      toast('Lengkapi nama dan jumlah setiap barang')
      return
    }
    if (!total) {
      toast('Total belanja harus lebih dari Rp0')
      return
    }
    setBusy(true)
    updateStockNote(note.id, {
      supplier: agen.name,
      supplierId: agen.id,
      items,
      total,
    })
      .then(() => {
        loadStockNotes(editing.date).catch(() => {})
        if (onSaved) onSaved()
        setMode('detail')
        toast(
          legacy
            ? 'Arsip catatan diperbarui · stok dan keuangan tetap'
            : 'Catatan diperbarui · Pembukuan & hutang disesuaikan',
        )
      })
      .catch((error: unknown) => {
        const e = error as { code?: string; message?: string }
        if (!e || e.code !== 'OFFLINE') toast(e && e.message ? e.message : 'Simpan arsip gagal')
      })
      .finally(() => setBusy(false))
  }

  const remove = () => {
    setBusy(true)
    deleteStockNote(note.id)
      .then(() => {
        loadStockNotes(editing.date).catch(() => {})
        if (onSaved) onSaved()
        onClose()
        toast(
          legacy
            ? 'Catatan dihapus · stok dan keuangan tetap'
            : 'Catatan dihapus · Pembukuan & hutang ikut dibatalkan',
        )
      })
      .catch((error: unknown) => {
        const e = error as { code?: string; message?: string }
        if (!e || e.code !== 'OFFLINE') toast(e && e.message ? e.message : 'Hapus arsip gagal')
      })
      .finally(() => setBusy(false))
  }

  return (
    <Sheet open={editing !== null} onClose={onClose} sheetClassName="sheet feature-sheet">
      {mode === 'detail' ? (
        <div>
          <div className="sheet-top">
            <div>
              <small className="page-kicker">{formatPurchaseDate(editing.date)}</small>
              <h2>{note.supplier}</h2>
            </div>
            <button className="sheet-close" onClick={onClose} aria-label="Tutup detail catatan">
              ×
            </button>
          </div>
          <div className="purchase-detail-meta">
            <span className="purchase-note-pills">
              <span className="source-pill">
                {note.source === 'impor' ? 'Impor' : note.source}
              </span>
              <span
                className={'source-pill ' + (note.statusBayar === 'utang' ? 'debt' : 'paid')}
              >
                {tagBayar(note)}
              </span>
            </span>
            <small>{note.items.length} jenis barang</small>
          </div>
          <div className="purchase-detail-list">
            {note.items.map((item, i) => {
              const parts = purchaseItemParts(item)
              return (
                <div className="purchase-detail-row" key={i}>
                  <b>{parts.name}</b>
                  <span>{parts.qty}</span>
                </div>
              )
            })}
          </div>
          <div className="purchase-detail-total">
            <span>Total belanja</span>
            <b>{money(note.total)}</b>
          </div>
          {note.statusBayar === 'utang' ? (
            <div className="purchase-detail-list">
              <div className="purchase-detail-row">
                <b>Sudah dibayar</b>
                <span>{money(note.dibayar)}</span>
              </div>
              <div className="purchase-detail-row">
                <b>Sisa hutang</b>
                <span>{money(note.sisaHutang)}</span>
              </div>
            </div>
          ) : null}
          {note.sisaHutang > 0 ? (
            <button className="primary-wide" onClick={() => onPayNote(note)}>
              Bayar Hutang · {money(note.sisaHutang)}
            </button>
          ) : null}
          <div className="purchase-archive-note">
            <Icon name="note" />
            <span>
              {legacy
                ? 'Catatan lama: perubahan di sini hanya memperbarui arsip catatan. Pembukuan dan stok produk tidak dihitung ulang.'
                : 'Perubahan di sini memperbarui Pembukuan & hutang: jurnal pengeluaran ikut disesuaikan, sisa hutang ikut dihitung ulang. Stok produk tidak berubah.'}
            </span>
          </div>
          <div className="purchase-detail-actions">
            <button className="back" onClick={onClose}>
              Tutup
            </button>
            <button className="delete-note" onClick={() => setMode('delete')}>
              <Icon name="trash" />
              Hapus
            </button>
            <button className="primary" onClick={() => setMode('edit')}>
              Ubah
            </button>
          </div>
        </div>
      ) : null}

      {mode === 'edit' ? (
        <div>
          <div className="sheet-top">
            <div>
              <small className="page-kicker">Ubah arsip belanja</small>
              <h2>Ubah Catatan</h2>
            </div>
            <button className="sheet-close" onClick={onClose} aria-label="Tutup perubahan catatan">
              ×
            </button>
          </div>
          <div className="purchase-detail-meta">
            <span className="purchase-note-pills">
              <span className="source-pill">
                {note.source === 'impor' ? 'Impor' : note.source}
              </span>
              <span
                className={'source-pill ' + (note.statusBayar === 'utang' ? 'debt' : 'paid')}
              >
                {tagBayar(note)}
              </span>
            </span>
            <small>Arsip transaksi</small>
          </div>
          <div className="form-stack">
            <label htmlFor="purchaseEditSupplier">Agen</label>
            <select
              id="purchaseEditSupplier"
              value={supplierId}
              onChange={(e) => setSupplierId(e.target.value)}
            >
              <option value="">Pilih agen…</option>
              {suppliers.map((s: Supplier) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <label>Daftar barang</label>
            <div className="purchase-edit-rows">
              {rows.map((row, i) => (
                <div className="purchase-edit-row" key={i}>
                  <input
                    className="purchase-edit-name"
                    placeholder="Nama barang"
                    aria-label="Nama barang"
                    value={row.name}
                    onChange={(e) =>
                      setRows((rs) => rs.map((r, j) => (j === i ? { ...r, name: e.target.value } : r)))
                    }
                  />
                  <input
                    className="purchase-edit-qty"
                    placeholder="Jumlah"
                    aria-label="Jumlah barang"
                    value={row.qty}
                    onChange={(e) =>
                      setRows((rs) => rs.map((r, j) => (j === i ? { ...r, qty: e.target.value } : r)))
                    }
                  />
                  <button
                    type="button"
                    aria-label="Hapus baris barang"
                    onClick={() => {
                      if (rows.length === 1) {
                        toast('Minimal satu barang')
                        return
                      }
                      setRows((rs) => rs.filter((_, j) => j !== i))
                    }}
                  >
                    <Icon name="trash" />
                  </button>
                </div>
              ))}
            </div>
            <button
              type="button"
              className="purchase-add-row"
              onClick={() => setRows((rs) => [...rs, { name: '', qty: '' }])}
            >
              + Tambah baris barang
            </button>
            <label htmlFor="purchaseEditTotal">Total belanja</label>
            <input
              id="purchaseEditTotal"
              inputMode="numeric"
              value={totalText}
              onChange={(e) => setTotalText(e.target.value.replace(/[^\d]/g, ''))}
            />
          </div>
          <div className="purchase-archive-note">
            <Icon name="alert" />
            <span>
              {legacy
                ? 'Menyimpan edit tidak mengubah ulang Pembukuan atau stok produk.'
                : 'Menyimpan edit menyesuaikan Pembukuan & sisa hutang. Cara bayar tidak bisa diubah di sini — hapus lalu buat ulang bila cara bayarnya salah.'}
            </span>
          </div>
          <div className="purchase-edit-actions">
            <button className="back" onClick={() => setMode('detail')}>
              Batal
            </button>
            <button className="primary" disabled={busy} onClick={saveEdit}>
              {busy ? 'Menyimpan…' : 'Simpan Perubahan'}
            </button>
          </div>
        </div>
      ) : null}

      {mode === 'delete' ? (
        <div className="purchase-delete-confirm">
          <div className="delete-confirm-icon" aria-hidden="true">
            <Icon name="trash" />
          </div>
          <h2>Yakin hapus catatan ini?</h2>
          <p>
            {note.supplier} · {money(note.total)} akan hilang dari arsip{' '}
            {formatPurchaseDate(editing.date)}.
          </p>
          <div className="purchase-archive-note">
            <Icon name="alert" />
            <span>
              {legacy
                ? 'Hanya arsip catatan yang dihapus. Pembukuan dan stok produk tidak berubah.'
                : 'Catatan, jurnal pengeluaran, dan pembayaran hutangnya ikut dibatalkan sehingga Pembukuan kembali seperti sebelum pembelian ini. Stok produk tidak berubah.'}
            </span>
          </div>
          <div className="purchase-delete-actions">
            <button className="back" onClick={() => setMode('detail')}>
              Batal
            </button>
            <button className="danger-confirm" disabled={busy} onClick={remove}>
              <Icon name="trash" />
              Hapus
            </button>
          </div>
        </div>
      ) : null}
    </Sheet>
  )
}
