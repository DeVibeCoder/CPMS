import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { format, parseISO } from "date-fns";
import {
  ArrowUpDown,
  Copy,
  Download,
  Eye,
  FileDown,
  FilePlus2,
  Loader2,
  Pencil,
  Plus,
  Printer,
  Search,
  SlidersHorizontal,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import { usePageMeta } from "@/store/pageMeta";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { repo } from "@/data";
import { useAuth, can } from "@/store/auth";
import { type SortKey, useReportFilters } from "@/store/reportFilters";
import type { Report } from "@/types";
import { cn } from "@/lib/utils";
import { downloadReportPdf, printReportPdf } from "@/lib/pdf";
import { isLocked } from "@/lib/reportStatus";
import {
  parseReportsCsv,
  reportsToCsv,
  templateCsv,
  type ParseResult,
} from "@/lib/reportCsv";
import { EMPTY_SILO_MESSAGE } from "@/lib/reportStatus";
import {
  planImport,
  runImport,
  type ImportOutcome,
  type ImportPlan,
} from "@/lib/importPlan";
import { Checkbox } from "@/components/ui/checkbox";
import { downloadText } from "@/lib/csv";
import { formatNumber } from "@/lib/utils";
import { toast } from "@/hooks/use-toast";

const PAGE_SIZE = 10;

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/**
 * Per-action colours for the row action icons.
 *
 * Written out as whole class strings because Tailwind scans source text — a
 * composed `text-${tone}-600` would never reach the stylesheet. The 600/400 pair
 * is deliberate: 600 carries on the white card, 400 on the dark one, and both
 * stay short of neon at a 14px glyph.
 *
 * `hover:text-*` is repeated rather than redundant. The ghost button's base
 * styling includes `hover:text-accent-foreground`, which would otherwise grey
 * the icon out on hover; naming the same modifier here lets tailwind-merge drop
 * it and keeps the hue through the interaction.
 */
const TONES = {
  blue: "text-blue-600 hover:text-blue-600 hover:bg-blue-500/10 dark:text-blue-400 dark:hover:text-blue-400",
  amber:
    "text-amber-600 hover:text-amber-600 hover:bg-amber-500/10 dark:text-amber-400 dark:hover:text-amber-400",
  orange:
    "text-orange-600 hover:text-orange-600 hover:bg-orange-500/10 dark:text-orange-400 dark:hover:text-orange-400",
  violet:
    "text-violet-600 hover:text-violet-600 hover:bg-violet-500/10 dark:text-violet-400 dark:hover:text-violet-400",
  emerald:
    "text-emerald-600 hover:text-emerald-600 hover:bg-emerald-500/10 dark:text-emerald-400 dark:hover:text-emerald-400",
  cyan: "text-cyan-600 hover:text-cyan-600 hover:bg-cyan-500/10 dark:text-cyan-400 dark:hover:text-cyan-400",
  red: "text-red-600 hover:text-red-600 hover:bg-red-500/10 dark:text-red-400 dark:hover:text-red-400",
} as const;

/** Outcome of a bulk import, shown in the results dialog. */
type ImportResult = ImportOutcome;

export default function ReportHistoryPage() {
  const navigate = useNavigate();
  const user = useAuth((s) => s.user);
  const canCreate = can(user?.role, "createReports");
  const canEdit = can(user?.role, "editReports");
  const canExport = can(user?.role, "exportPdf");
  const canDelete = can(user?.role, "deleteReports");
  // Bulk import rewrites history in one action, so it is admin-only.
  const canBulk = can(user?.role, "backup");
  // Reverting unlocks a signed-off record, so it is an administrator override —
  // dispatch can finalise a report but cannot undo one.
  const canRevert = can(user?.role, "settings");

  const [reports, setReports] = useState<Report[] | null>(null);
  // The filters, sort and page live in a store rather than in this component so
  // they survive opening a report and coming back. ReportsScope bounds how long
  // that lasts: leaving the section returns them to the current month.
  const month = useReportFilters((s) => s.month);
  const year = useReportFilters((s) => s.year);
  const setMonth = useReportFilters((s) => s.setMonth);
  const setYear = useReportFilters((s) => s.setYear);
  const query = useReportFilters((s) => s.query);
  const setQuery = useReportFilters((s) => s.setQuery);
  const sortKey = useReportFilters((s) => s.sortKey);
  const sortDir = useReportFilters((s) => s.sortDir);
  const setSort = useReportFilters((s) => s.setSort);
  const page = useReportFilters((s) => s.page);
  const setPage = useReportFilters((s) => s.setPage);
  const [toDelete, setToDelete] = useState<Report | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [toRevert, setToRevert] = useState<Report | null>(null);
  const [reverting, setReverting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  /** A parsed file and its plan, shown for review before anything is written. */
  const [pendingImport, setPendingImport] = useState<{
    parsed: ParseResult;
    plan: ImportPlan;
  } | null>(null);
  /** The empty-silo tick box in the preview. Reset for every new file. */
  const [emptySiloConfirmed, setEmptySiloConfirmed] = useState(false);
  const importCsvRef = useRef<HTMLInputElement>(null);

  usePageMeta("Report History", "Manage all daily cement stock reports.");
  const activeFilters = (month !== "all" ? 1 : 0) + (year !== "all" ? 1 : 0);

  const load = () => repo.listReports().then(setReports);
  useEffect(() => {
    load();
  }, []);

  const years = useMemo(() => {
    const set = new Set<string>();
    reports?.forEach((r) => set.add(r.date.slice(0, 4)));
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [reports]);

  const filtered = useMemo(() => {
    if (!reports) return [];
    const q = query.toLowerCase().trim();
    let rows = reports.filter((r) => {
      const d = parseISO(r.date);
      if (month !== "all" && d.getMonth() !== Number(month)) return false;
      if (year !== "all" && r.date.slice(0, 4) !== year) return false;
      if (q) {
        return (
          r.date.includes(q) ||
          format(d, "MMMM yyyy").toLowerCase().includes(q) ||
          format(d, "dd MMM yyyy").toLowerCase().includes(q) ||
          r.createdByName.toLowerCase().includes(q) ||
          r.status.includes(q)
        );
      }
      return true;
    });
    rows = [...rows].sort((a, b) => {
      const av = a[sortKey] ?? "";
      const bv = b[sortKey] ?? "";
      const cmp = String(av).localeCompare(String(bv));
      return sortDir === "asc" ? cmp : -cmp;
    });
    return rows;
  }, [reports, query, month, year, sortKey, sortDir]);

  /**
   * A single month is at most 31 rows, so it is shown whole inside a fixed,
   * scrollable area — paging through a month a third at a time made comparing
   * days needlessly awkward. "All Months" can be years of history, so that view
   * keeps its pager.
   */
  const monthView = month !== "all";
  const totalPages = monthView
    ? 1
    : Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageRows = monthView
    ? filtered
    : filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSort(key, sortDir === "asc" ? "desc" : "asc");
    else setSort(key, "desc");
  };

  const resetPage = () => setPage(1);

  const doDelete = async () => {
    if (!toDelete) return;
    setDeleting(true);
    try {
      await repo.deleteReport(toDelete.id);
      toast({ variant: "success", title: "Report deleted" });
      setToDelete(null);
      await load();
    } catch {
      toast({ variant: "destructive", title: "Could not delete report" });
    } finally {
      setDeleting(false);
    }
  };

  /**
   * Send a finalised report back to draft.
   *
   * The only way to change a final report — it becomes editable again, and drops
   * off the cement bin card until it is finalised a second time. Deliberately an
   * explicit action rather than an implicit unlock on the edit screen.
   */
  const doRevert = async () => {
    if (!toRevert || !user) return;
    setReverting(true);
    try {
      await repo.updateReport(toRevert.id, {
        status: "draft",
        updatedByName: user.name,
      });
      toast({
        variant: "success",
        title: "Reverted to draft",
        description:
          "The report is editable again and is no longer counted on the cement bin card.",
      });
      setToRevert(null);
      await load();
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Could not revert the report",
        description: e instanceof Error ? e.message : undefined,
      });
    } finally {
      setReverting(false);
    }
  };

  const onDownloadTemplate = () => {
    downloadText("cpsm-report-template.csv", templateCsv());
    toast({
      variant: "success",
      title: "Template downloaded",
      description:
        "Fill one row per report date, then use Import. Extra columns are ignored.",
    });
  };

  const onExportCsv = () => {
    if (!reports || reports.length === 0) {
      toast({ variant: "destructive", title: "There is nothing to export yet." });
      return;
    }
    downloadText(
      `cpsm-reports-${format(new Date(), "yyyy-MM-dd")}.csv`,
      reportsToCsv(reports),
    );
    toast({
      variant: "success",
      title: `Exported ${reports.length} report${reports.length === 1 ? "" : "s"}`,
    });
  };

  /**
   * Import a filled template, in two steps: preview, then write.
   *
   * Import only creates. A date that already has a report, draft or final, is
   * skipped and left as it is, and so is a row that would add a shipment to a
   * date that already has one (see `planImport`). The preview lists new,
   * skipped and rejected rows before anything is written; a final row at 0.00
   * MT also needs the empty-silo confirmation there. Cancelling writes nothing.
   *
   * If the existing records cannot be read, there is no preview and no import:
   * a failed read is never taken to mean "no existing records".
   */
  const onImportCsv = async (file?: File) => {
    if (!file || !user) return;
    setImporting(true);
    try {
      const parsed = parseReportsCsv(await file.text());
      const [reports, shipments] = await Promise.all([
        repo.listReports(),
        repo.listShipments(),
      ]);
      setEmptySiloConfirmed(false);
      setPendingImport({
        parsed,
        plan: planImport(parsed, reports, shipments),
      });
    } catch (e) {
      setImportResult({
        created: 0,
        shipments: 0,
        skipped: [],
        errors: [
          `Nothing was imported. ${e instanceof Error ? e.message : "The file could not be read."}`,
        ],
      });
    } finally {
      setImporting(false);
      // Allow re-picking the same file after a correction.
      if (importCsvRef.current) importCsvRef.current.value = "";
    }
  };

  const cancelImport = () => {
    setPendingImport(null);
    setEmptySiloConfirmed(false);
    toast({ title: "Import cancelled", description: "Nothing was imported." });
  };

  /** Write the previewed import. Only reachable from the preview's button. */
  const confirmImport = async () => {
    if (!pendingImport || !user) return;
    setImporting(true);

    // The import and the list refresh are separate steps, so a failed refresh
    // can never replace the result of an import that did write records.
    let outcome: ImportResult;
    try {
      outcome = await runImport(
        pendingImport.parsed,
        repo,
        user,
        emptySiloConfirmed,
      );
    } catch (e) {
      // runImport throws only before its first write (the re-read, or a
      // missing empty-silo confirmation). Failures while writing are caught
      // per row and returned in the outcome instead.
      setPendingImport(null);
      setImportResult({
        created: 0,
        shipments: 0,
        skipped: [],
        errors: [
          `The import could not start, so nothing was imported. ${e instanceof Error ? e.message : ""}`.trim(),
        ],
      });
      setImporting(false);
      setEmptySiloConfirmed(false);
      return;
    }

    setPendingImport(null);
    setImportResult(outcome);
    setImporting(false);
    setEmptySiloConfirmed(false);

    try {
      await load();
    } catch (e) {
      toast({
        variant: "destructive",
        title: "The report list could not refresh",
        description: `The import finished as shown. Reload the page to see the new reports.${e instanceof Error ? ` (${e.message})` : ""}`,
      });
    }
  };

  const doDuplicate = async (r: Report) => {
    if (!user) return;
    const newDate = format(new Date(), "yyyy-MM-dd");
    const existing = await repo.getReportByDate(newDate);
    const target = existing ? r.date : newDate;
    try {
      const copy = await repo.duplicateReport(r.id, target, user);
      toast({
        variant: "success",
        title: "Report duplicated",
        description: "Opening the copy for editing.",
      });
      navigate(`/reports/${copy.id}/edit`);
    } catch {
      toast({ variant: "destructive", title: "Could not duplicate report" });
    }
  };

  /**
   * One compact icon per permitted action, laid out in a single row.
   *
   * Everything a role may do is visible at a glance — there is no overflow menu,
   * so an action is either an icon or it is not offered at all. The icon is the
   * whole control, so each carries a tooltip and an accessible name.
   *
   * Each action has its own hue so a row can be scanned by colour rather than by
   * reading six near-identical grey glyphs. Colour is never the only signal —
   * the shape and the tooltip still identify the action for anyone who cannot
   * separate the hues.
   */
  const RowActions = ({ r }: { r: Report }) => {
    const actions: Array<{
      key: string;
      label: string;
      icon: typeof Eye;
      onClick: () => void;
      /** Hue for this action. See TONES. */
      tone: keyof typeof TONES;
    }> = [
      {
        key: "view",
        label: "View",
        icon: Eye,
        onClick: () => navigate(`/reports/${r.id}`),
        tone: "blue",
      },
    ];

    // A draft is editable by anyone who may edit. A final report can only be
    // reopened by an administrator, so dispatch simply sees neither action.
    if (canEdit && !isLocked(r)) {
      actions.push({
        key: "edit",
        label: "Edit",
        icon: Pencil,
        onClick: () => navigate(`/reports/${r.id}/edit`),
        tone: "amber",
      });
    }
    if (canRevert && isLocked(r)) {
      actions.push({
        key: "revert",
        label: "Revert to draft",
        icon: Undo2,
        onClick: () => setToRevert(r),
        tone: "orange",
      });
    }
    if (canExport) {
      actions.push(
        {
          key: "print",
          label: "Print",
          icon: Printer,
          onClick: () => printReportPdf(r),
          tone: "violet",
        },
        {
          key: "pdf",
          label: "Download PDF",
          icon: Download,
          onClick: () => downloadReportPdf(r),
          tone: "emerald",
        },
      );
    }
    if (canCreate) {
      actions.push({
        key: "duplicate",
        label: "Duplicate",
        icon: Copy,
        onClick: () => doDuplicate(r),
        tone: "cyan",
      });
    }
    if (canDelete) {
      actions.push({
        key: "delete",
        label: "Delete",
        icon: Trash2,
        onClick: () => setToDelete(r),
        tone: "red",
      });
    }

    return (
      <div className="flex items-center justify-end gap-0.5 md:gap-0">
        {actions.map((a) => (
          <Tooltip key={a.key} delayDuration={200}>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label={a.label}
                className={cn(
                  // Compact on the desktop table, comfortably tappable on the
                  // mobile card where the same row is reused. The glyph size has
                  // to be set here rather than on the icon itself: the button
                  // base carries `[&_svg]:size-4`, which outranks a plain class
                  // on the svg.
                  "h-9 w-9 shrink-0 md:h-6 md:w-6 md:[&_svg]:size-3.5",
                  TONES[a.tone],
                )}
                onClick={a.onClick}
              >
                <a.icon />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{a.label}</TooltipContent>
          </Tooltip>
        ))}
      </div>
    );
  };

  const SortHead = ({ label, k }: { label: string; k: SortKey }) => (
    <TableHead>
      <button
        onClick={() => toggleSort(k)}
        className="inline-flex items-center gap-1 hover:text-foreground"
      >
        {label}
        <ArrowUpDown className="h-3 w-3" />
      </button>
    </TableHead>
  );

  return (
    <div>
      <Card>
        <CardContent className="p-0">
          {/* Toolbar: search + compact filters + create */}
          <div className="flex flex-col gap-2 border-b border-border p-4 sm:flex-row sm:items-center">
            <div className="relative min-w-0 flex-1 sm:max-w-[16rem]">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="Search reports…"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  resetPage();
                }}
                className="h-9 pl-9"
              />
            </div>
            {/* Desktop filters */}
            <div className="hidden gap-2 md:flex">
              <Select
                value={month}
                onValueChange={(v) => {
                  setMonth(v);
                  resetPage();
                }}
              >
                <SelectTrigger className="h-9 w-[9.5rem]">
                  <SelectValue placeholder="Month" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Months</SelectItem>
                  {MONTHS.map((m, i) => (
                    <SelectItem key={m} value={String(i)}>
                      {m}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select
                value={year}
                onValueChange={(v) => {
                  setYear(v);
                  resetPage();
                }}
              >
                <SelectTrigger className="h-9 w-[7.5rem]">
                  <SelectValue placeholder="Year" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Years</SelectItem>
                  {years.map((y) => (
                    <SelectItem key={y} value={y}>
                      {y}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Mobile filters button */}
            <Button
              variant="outline"
              className="shrink-0 md:hidden"
              onClick={() => setFiltersOpen(true)}
            >
              <SlidersHorizontal className="h-4 w-4" />
              {/* Admins find the bulk import/export inside this sheet too, so
                  the label says so rather than hiding them behind "Filters". */}
              {canBulk ? "Filters & Tools" : "Filters"}
              {activeFilters > 0 && (
                <span className="ml-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[11px] font-semibold text-primary-foreground">
                  {activeFilters}
                </span>
              )}
            </Button>

            {/* Bulk tools — admin only. Grouped to the right so they read as
                maintenance actions rather than part of the daily workflow. */}
            {canBulk && (
              <div className="hidden shrink-0 gap-2 md:ml-auto md:flex">
                <Button variant="outline" size="sm" onClick={onDownloadTemplate}>
                  <FileDown className="h-4 w-4" />
                  Template
                </Button>
                <input
                  ref={importCsvRef}
                  type="file"
                  accept=".csv,text/csv"
                  className="hidden"
                  onChange={(e) => onImportCsv(e.target.files?.[0])}
                />
                <Button
                  variant="outline"
                  size="sm"
                  disabled={importing}
                  onClick={() => importCsvRef.current?.click()}
                >
                  {importing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Upload className="h-4 w-4" />
                  )}
                  Import
                </Button>
                <Button variant="outline" size="sm" onClick={onExportCsv}>
                  <Download className="h-4 w-4" />
                  Export
                </Button>
              </div>
            )}

            {canCreate && (
              <Button
                className={cn(
                  "hidden shrink-0 md:inline-flex",
                  !canBulk && "sm:ml-auto",
                )}
                onClick={() => navigate("/reports/new")}
              >
                <FilePlus2 className="h-4 w-4" />
                Create New Report
              </Button>
            )}
          </div>

          {!reports ? (
            <div className="space-y-2 p-4">
              {Array.from({ length: 6 }).map((_, i) => (
                <Skeleton key={i} className="h-12" />
              ))}
            </div>
          ) : (
            <>
              {/* Desktop / tablet table. In month view the body scrolls inside
                  a fixed area with the header pinned, so the toolbar and the
                  page around it never move as months are switched. */}
              <div className="hidden md:block">
                <Table
                  containerClassName={cn(
                    monthView && "max-h-[calc(100vh-19rem)] min-h-[20rem]",
                  )}
                >
                  <TableHeader
                    className={cn(
                      monthView && "sticky top-0 z-10 bg-card shadow-[0_1px_0_hsl(var(--border))]",
                    )}
                  >
                    <TableRow>
                      <SortHead label="Date" k="date" />
                      <SortHead label="Created By" k="createdByName" />
                      <SortHead label="Created" k="createdAt" />
                      <SortHead label="Last Updated" k="updatedAt" />
                      <TableHead className="text-right">Production (MT)</TableHead>
                      <TableHead className="text-right">Sales (MT)</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {pageRows.map((r) => {
                      return (
                        <TableRow key={r.id}>
                          <TableCell className="font-medium">
                            <button
                              onClick={() => navigate(`/reports/${r.id}`)}
                              className="hover:text-primary hover:underline"
                            >
                              {format(parseISO(r.date), "dd MMM yyyy")}
                            </button>
                            <div className="text-xs font-normal text-muted-foreground">
                              {format(parseISO(r.date), "EEEE")}
                            </div>
                          </TableCell>
                          <TableCell>{r.createdByName}</TableCell>
                          <TableCell className="text-muted-foreground">
                            {format(parseISO(r.createdAt), "dd MMM, HH:mm")}
                          </TableCell>
                          <TableCell className="text-muted-foreground">
                            {format(parseISO(r.updatedAt), "dd MMM, HH:mm")}
                          </TableCell>
                          <TableCell className="text-right font-semibold tabular-nums">
                            {formatNumber(r.data.silo.production, {
                              decimals: 2,
                            })}
                          </TableCell>
                          <TableCell className="text-right font-semibold tabular-nums">
                            {formatNumber(r.data.silo.sales, { decimals: 2 })}
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant={
                                r.status === "final" ? "success" : "secondary"
                              }
                              className="capitalize"
                            >
                              {r.status}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right">
                            <RowActions r={r} />
                          </TableCell>
                        </TableRow>
                      );
                    })}
                    {pageRows.length === 0 && (
                      <TableRow>
                        <TableCell
                          colSpan={8}
                          className="py-16 text-center text-sm text-muted-foreground"
                        >
                          No reports match your filters.
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>

              {/* Mobile report cards */}
              {/* Mobile keeps a single scroll surface — the page itself — so a
                  whole month simply scrolls with it rather than trapping the
                  finger inside a nested scroller. */}
              <div className="space-y-3 p-3 md:hidden">
                {pageRows.map((r) => {
                  return (
                    <div
                      key={r.id}
                      className="rounded-xl border border-border bg-card p-4 shadow-sm"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button
                          className="min-w-0 flex-1 text-left"
                          onClick={() => navigate(`/reports/${r.id}`)}
                        >
                          <div className="text-base font-semibold">
                            {format(parseISO(r.date), "dd MMM yyyy")}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {format(parseISO(r.date), "EEEE")}
                          </div>
                        </button>
                        <Badge
                          variant={
                            r.status === "final" ? "success" : "secondary"
                          }
                          className="capitalize"
                        >
                          {r.status}
                        </Badge>
                      </div>
                      <div className="mt-3 grid grid-cols-2 gap-y-2 border-t border-border pt-3 text-xs">
                        <div>
                          <div className="text-muted-foreground">Production</div>
                          <div className="font-medium tabular-nums text-foreground">
                            {formatNumber(r.data.silo.production, {
                              decimals: 2,
                            })}{" "}
                            MT
                          </div>
                        </div>
                        <div>
                          <div className="text-muted-foreground">Sales</div>
                          <div className="font-medium tabular-nums text-foreground">
                            {formatNumber(r.data.silo.sales, { decimals: 2 })} MT
                          </div>
                        </div>
                        <div>
                          <div className="text-muted-foreground">Created By</div>
                          <div className="font-medium text-foreground">
                            {r.createdByName}
                          </div>
                        </div>
                        <div>
                          <div className="text-muted-foreground">Last Updated</div>
                          <div className="font-medium text-foreground">
                            {format(parseISO(r.updatedAt), "dd MMM, HH:mm")}
                          </div>
                        </div>
                      </div>
                      <div className="mt-3 border-t border-border pt-2">
                        <RowActions r={r} />
                      </div>
                    </div>
                  );
                })}
                {pageRows.length === 0 && (
                  <div className="py-16 text-center text-sm text-muted-foreground">
                    No reports match your filters.
                  </div>
                )}
              </div>
            </>
          )}

          {/* Month view has no pager, so the count is stated instead — the
              scroll area otherwise gives no sense of how much is in it. */}
          {reports && monthView && (
            <div className="border-t border-border p-4 text-sm text-muted-foreground">
              {filtered.length} report{filtered.length === 1 ? "" : "s"} in{" "}
              {MONTHS[Number(month)]}
              {year !== "all" ? ` ${year}` : ""}
            </div>
          )}

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="flex items-center justify-between border-t border-border p-4">
              <div className="text-sm text-muted-foreground">
                Page {safePage} of {totalPages}
              </div>
              <div className="flex gap-1.5">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={safePage === 1}
                  onClick={() => setPage(Math.max(1, safePage - 1))}
                >
                  Previous
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={safePage === totalPages}
                  onClick={() => setPage(Math.min(totalPages, safePage + 1))}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Mobile: floating create button */}
      {canCreate && (
        <button
          onClick={() => navigate("/reports/new")}
          aria-label="Create new report"
          className="fixed bottom-20 right-4 z-30 flex h-14 w-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-elevated transition-transform active:scale-95 md:hidden"
        >
          <Plus className="h-6 w-6" />
        </button>
      )}

      {/* Mobile: filters bottom sheet */}
      <Sheet open={filtersOpen} onOpenChange={setFiltersOpen}>
        <SheetContent>
          <SheetHeader>
            <SheetTitle>Filter reports</SheetTitle>
          </SheetHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Month</label>
              <Select
                value={month}
                onValueChange={(v) => {
                  setMonth(v);
                  resetPage();
                }}
              >
                <SelectTrigger className="h-11">
                  <SelectValue placeholder="Month" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Months</SelectItem>
                  {MONTHS.map((m, i) => (
                    <SelectItem key={m} value={String(i)}>
                      {m}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Year</label>
              <Select
                value={year}
                onValueChange={(v) => {
                  setYear(v);
                  resetPage();
                }}
              >
                <SelectTrigger className="h-11">
                  <SelectValue placeholder="Year" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Years</SelectItem>
                  {years.map((y) => (
                    <SelectItem key={y} value={y}>
                      {y}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex gap-2 pt-1">
              <Button
                variant="outline"
                className="flex-1"
                size="lg"
                onClick={() => {
                  setMonth("all");
                  setYear("all");
                  resetPage();
                }}
              >
                Clear
              </Button>
              <Button
                className="flex-1"
                size="lg"
                onClick={() => setFiltersOpen(false)}
              >
                Show {filtered.length} result{filtered.length === 1 ? "" : "s"}
              </Button>
            </div>

            {/* Bulk tools. They live in the desktop toolbar, which is hidden on
                a phone — without this an administrator on mobile would have no
                route to them at all. */}
            {canBulk && (
              <div className="space-y-2 border-t border-border pt-4">
                <p className="text-sm font-medium">Bulk data (admin)</p>
                <div className="grid grid-cols-1 gap-2">
                  <Button
                    variant="outline"
                    size="lg"
                    className="justify-start"
                    onClick={() => {
                      setFiltersOpen(false);
                      onDownloadTemplate();
                    }}
                  >
                    <FileDown className="h-4 w-4" />
                    Download Template
                  </Button>
                  <Button
                    variant="outline"
                    size="lg"
                    className="justify-start"
                    disabled={importing}
                    onClick={() => {
                      setFiltersOpen(false);
                      importCsvRef.current?.click();
                    }}
                  >
                    {importing ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Upload className="h-4 w-4" />
                    )}
                    Import Reports
                  </Button>
                  <Button
                    variant="outline"
                    size="lg"
                    className="justify-start"
                    onClick={() => {
                      setFiltersOpen(false);
                      onExportCsv();
                    }}
                  >
                    <Download className="h-4 w-4" />
                    Export Reports
                  </Button>
                </div>
              </div>
            )}
          </div>
        </SheetContent>
      </Sheet>

      {/* Import preview — nothing is written until "Import" is pressed here.
          Closing the dialog any other way cancels the import. */}
      <Dialog
        open={Boolean(pendingImport)}
        onOpenChange={(o) => {
          if (!o && pendingImport && !importing) cancelImport();
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Review import</DialogTitle>
            <DialogDescription>
              Import only adds reports for new dates. Existing reports and
              shipments are never changed.
            </DialogDescription>
          </DialogHeader>

          {pendingImport && (
            <div className="space-y-4">
              <div className="grid grid-cols-3 gap-3">
                {[
                  { label: "New", value: pendingImport.plan.create.length },
                  { label: "Skipped", value: pendingImport.plan.skipped.length },
                  { label: "Rejected", value: pendingImport.plan.rejected.length },
                ].map((s) => (
                  <div
                    key={s.label}
                    className="rounded-lg border border-border bg-muted/30 p-3 text-center"
                  >
                    <div className="text-2xl font-bold tabular-nums">{s.value}</div>
                    <div className="text-xs text-muted-foreground">{s.label}</div>
                  </div>
                ))}
              </div>

              {pendingImport.plan.create.length > 0 && (
                <div>
                  <p className="mb-1.5 text-sm font-semibold">Will be created</p>
                  <div className="max-h-32 overflow-auto rounded-lg border border-border bg-muted/30 p-3 scrollbar-thin">
                    <ul className="space-y-1 text-xs">
                      {pendingImport.plan.create.map((r) => (
                        <li key={r.date}>
                          {format(parseISO(r.date), "dd MMM yyyy")} · {r.status}
                          {(r.data.silo.newShipment ?? 0) > 0 &&
                            ` · new shipment ${formatNumber(r.data.silo.newShipment ?? 0, { decimals: 2 })} MT`}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}

              <ImportDetails
                skipped={pendingImport.plan.skipped}
                errors={pendingImport.plan.rejected}
                dateFormat={pendingImport.plan.dateFormat}
              />

              {pendingImport.plan.emptySiloDates.length > 0 && (
                <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3">
                  <p className="text-sm font-semibold text-destructive">
                    {EMPTY_SILO_MESSAGE}
                  </p>
                  <p className="mt-1 text-xs text-destructive">
                    Final rows at 0.00 MT:{" "}
                    {pendingImport.plan.emptySiloDates
                      .map((d) => format(parseISO(d), "dd MMM yyyy"))
                      .join(", ")}
                  </p>
                  <label className="mt-2.5 flex items-start gap-2 text-xs font-medium">
                    <Checkbox
                      checked={emptySiloConfirmed}
                      onCheckedChange={(v) => setEmptySiloConfirmed(v === true)}
                      className="mt-0.5"
                    />
                    I confirm the silo was physically empty on these dates.
                  </label>
                </div>
              )}
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={cancelImport} disabled={importing}>
              Cancel import
            </Button>
            <Button
              onClick={confirmImport}
              disabled={
                importing ||
                !pendingImport ||
                pendingImport.plan.create.length === 0 ||
                (pendingImport.plan.emptySiloDates.length > 0 && !emptySiloConfirmed)
              }
            >
              {importing && <Loader2 className="h-4 w-4 animate-spin" />}
              Import {pendingImport?.plan.create.length ?? 0} new report
              {pendingImport?.plan.create.length === 1 ? "" : "s"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={Boolean(toRevert)}
        onOpenChange={(o) => !o && setToRevert(null)}
        title="Revert to draft?"
        description={
          toRevert
            ? `The report for ${format(parseISO(toRevert.date), "dd MMM yyyy")} will become editable again and will drop off the cement bin card until it is marked final once more. Later balances will be recalculated.`
            : ""
        }
        confirmLabel="Revert to Draft"
        loading={reverting}
        onConfirm={doRevert}
      />

      {/* Import results — shown after every import, successful or not, so a
          partial load is never silent. */}
      <Dialog
        open={Boolean(importResult)}
        onOpenChange={(o) => !o && setImportResult(null)}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Import finished</DialogTitle>
            <DialogDescription>
              Only new dates were added. Existing reports and shipments were
              left unchanged.
            </DialogDescription>
          </DialogHeader>

          {importResult && (
            <div className="space-y-4">
              <div className="grid grid-cols-4 gap-3">
                {[
                  { label: "Created", value: importResult.created },
                  { label: "Shipments", value: importResult.shipments },
                  { label: "Skipped", value: importResult.skipped.length },
                  { label: "Not imported", value: importResult.errors.length },
                ].map((s) => (
                  <div
                    key={s.label}
                    className="rounded-lg border border-border bg-muted/30 p-3 text-center"
                  >
                    <div className="text-2xl font-bold tabular-nums">
                      {s.value}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {s.label}
                    </div>
                  </div>
                ))}
              </div>

              <ImportDetails
                skipped={importResult.skipped}
                errors={importResult.errors}
                dateFormat={importResult.dateFormat}
              />
            </div>
          )}

          <DialogFooter>
            <Button onClick={() => setImportResult(null)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={Boolean(toDelete)}
        onOpenChange={(o) => !o && setToDelete(null)}
        title="Delete report?"
        description={
          toDelete
            ? `The stock report for ${format(parseISO(toDelete.date), "dd MMM yyyy")} will be permanently removed. This cannot be undone.`
            : ""
        }
        destructive
        confirmLabel="Delete"
        loading={deleting}
        onConfirm={doDelete}
      />
    </div>
  );
}

/**
 * Skipped dates (with why) and rejected rows, shared by the import preview and
 * the results dialog so both explain the same rows the same way.
 */
function ImportDetails({
  skipped,
  errors,
  dateFormat,
}: {
  skipped: { date: string; reason: string }[];
  errors: string[];
  dateFormat?: string;
}) {
  return (
    <>
      {/* A date order that had to be inferred is always shown. Reading 7/1 as
          the wrong month would misfile a day's stock silently, so the guess is
          put in front of the user to check. */}
      {dateFormat && (
        <p className="rounded-lg border border-border bg-muted/30 p-2.5 text-xs text-muted-foreground">
          Dates in this file were read as{" "}
          <span className="font-semibold text-foreground">{dateFormat}</span>.
          Check a row or two — if that is wrong, re-save the file using
          YYYY-MM-DD and import again.
        </p>
      )}

      {skipped.length > 0 && (
        <div>
          <p className="mb-1.5 text-sm font-semibold">
            {skipped.length} existing date{skipped.length === 1 ? "" : "s"}{" "}
            skipped
          </p>
          <div className="max-h-40 overflow-auto rounded-lg border border-border bg-muted/30 p-3 scrollbar-thin">
            <ul className="space-y-1.5 text-xs">
              {skipped.map((s) => (
                <li key={s.date}>
                  <span className="font-semibold">
                    {format(parseISO(s.date), "dd MMM yyyy")}:
                  </span>{" "}
                  <span className="text-muted-foreground">{s.reason}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {errors.length > 0 && (
        <div>
          <p className="mb-1.5 text-sm font-semibold text-destructive">
            {errors.length} row{errors.length === 1 ? "" : "s"} rejected
          </p>
          <div className="max-h-40 overflow-auto rounded-lg border border-destructive/30 bg-destructive/5 p-3 scrollbar-thin">
            <ul className="space-y-1 text-xs text-destructive">
              {errors.map((err, i) => (
                <li key={i}>{err}</li>
              ))}
            </ul>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            Fix those rows and import the file again. Dates already imported
            will be skipped, not duplicated.
          </p>
        </div>
      )}
    </>
  );
}
