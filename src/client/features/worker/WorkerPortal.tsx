import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Clock,
  CloudOff,
  Coins,
  Cpu,
  Edit3,
  FileText,
  FolderOpen,
  History,
  KeyRound,
  Layers,
  MessageCircle,
  Minus,
  Moon,
  Pause,
  Play,
  Plus,
  Printer,
  QrCode,
  RefreshCw,
  Rocket,
  RotateCcw,
  Search,
  ShieldCheck,
  BookOpen,
  Building2,
  Sparkles,
  Star,
  Timer,
  Trash2,
  Wrench,
  Flame,
} from 'lucide-react';
import type {
  BootstrapPayload,
  OperationMeta,
  ProductMeta,
  PayrollCalcResult,
  PurchaseOrderInfo,
  ReportSubmitPayload,
  SystemPayrollConfig,
  DailyPlanRow,
  ProductionLogDto,
} from '@shared/types';
import {
  calculateTurnPayroll,
  DEFAULT_PAYROLL_CONFIG,
  getVietnamDateString,
  isObjectiveStopReason,
  isVietnamSunday,
} from '@shared/payrollEngine';
import { getShiftProductionWorkDate, getLogEffectiveWorkDate } from '@shared/shiftDateHelper';
import { matchesSearch, removeVietnameseTones } from '@shared/vnSearch';
import { getWinWinPreferredMachines } from '@shared/winWinMachineRouting';
import { useAuth } from '../../context/AuthContext';
import { apiClient } from '../../lib/apiClient';
import { compressImageToDataUrl } from '../../lib/imageCompressor';
import {
  formatDateVn,
  formatDurationSec,
  formatNumber,
  formatVnd,
} from '../../lib/formatters';
import { isStaticHost, navigateTo } from '../../lib/navigation';
import {
  isSupabaseConnected,
  saveStoredSupabaseConfig,
  fetchLogsFromSupabase,
  fetchDailyPlanFromSupabase,
  pushDailyPlanToSupabase,
  subscribeSupabaseDailyPlanChanges,
  subscribeSupabaseLogChanges,
  deleteLogFromSupabase,
} from '../../lib/supabaseClient';
import {
  saveClientStoredLog,
  syncClientStoredLogsWithCloud,
  getAllFallbackLogs,
  getFallbackBootstrap,
  getFallbackDailyPlan,
  saveFallbackDailyPlan,
  deleteFallbackLog,
  ensureProductExists,
  ensureOperationExists,
  FALLBACK_OPERATIONS,
  FALLBACK_ORDERS,
  FALLBACK_PRODUCTS,
} from '../../lib/clientFallbackStore';
import {
  flushOfflineOutbox,
  generateIdempotentRecordUid,
  getOfflineOutbox,
  QueuedOfflineReport,
  submitReportWithOfflineFallback,
  subscribeOfflineOutbox,
} from '../../lib/offlineOutbox';
import { Badge, Button, Card, Modal, useToast } from '../../components/ui/IndustrialPrimitives';
import { QrScannerModal, SampleQrPreset } from './QrScannerModal';
import { PickerOptionItem, SearchablePickerSheet } from './SearchablePickerSheet';
import { WorkerGuideModal } from './WorkerGuideModal';
import { TelegramLinkModal } from './TelegramLinkModal';
import { FaiInspectionModal } from './FaiInspectionModal';
import { DrawingViewerModal } from './DrawingViewerModal';
import { EditReportModal } from './EditReportModal';
import { voidLogOnSupabase } from '../../lib/supabaseClient';
import { voidFallbackLog } from '../../lib/clientFallbackStore';
import {
  applyManualToolEdges,
  computeStopTimerElapsed,
  estimateScrapDamageValue,
  getShiftPresetTimes,
  loadStopTimerFromStorage,
  parseTravelerQrPayload,
  pausePersistentStopTimer,
  resetPersistentStopTimer,
  resolveQrToShopfloorSelection,
  RUN_TIMER_STORAGE_KEY,
  saveStopTimerToStorage,
  startPersistentStopTimer,
  STOP_TIMER_STORAGE_KEY,
  StopTimerState,
  syncAutoToolEdges,
  ToolEdgesState,
} from './shopfloorHelpers';

type WorkerTab = 'REPORT' | 'ORDERS_FAI' | 'SALARY_HISTORY';
type PickerKind = 'PO' | 'PRODUCT' | 'OPERATION' | 'MACHINE' | 'TOOL' | null;

const SHIFT_OPTIONS = [
  { value: 'Ca 1 (Sáng 06h-14h)', shortLabel: 'Ca 1 (06h-14h)', badge: '1.0x' },
  { value: 'Ca 2 (Chiều 14h-22h)', shortLabel: 'Ca 2 (14h-22h)', badge: '+Ăn ca' },
  { value: 'Ca 3 (Đêm 22h-06h)', shortLabel: 'Ca 3 Đêm (22h-06h)', badge: '1.3x +Ăn' },
  { value: 'Ca Hành chính (07h30-16h30)', shortLabel: 'Hành chính', badge: '07:30-16:30' },
];

const STOP_REASONS = [
  {
    value: 'Không có dừng máy',
    label: '⏸️ Không có dừng máy',
    sub: 'Máy chạy bình thường',
    paid: false,
  },
  {
    value: 'Chờ phôi / Chờ cẩu',
    label: '🏗️ Chờ phôi / Chờ cẩu nâng hạ',
    sub: 'Khách quan — Hưởng 100% lương CB',
    paid: true,
  },
  {
    value: 'Máy hỏng / Sự cố điện',
    label: '🔧 Máy hỏng / Sự cố điện - khí nén',
    sub: 'Khách quan — Hưởng 100% lương CB',
    paid: true,
  },
  {
    value: 'Chờ duyệt mẫu đầu FAI / QC',
    label: '📐 Chờ KCS duyệt con đầu (FAI) / bản vẽ',
    sub: 'Khách quan — Hưởng 100% lương CB',
    paid: true,
  },
  {
    value: 'Thay dao / Setup gá đặt',
    label: '🛠️ Thay dao / Setup gá đặt chi tiết',
    sub: 'Đã tính trong ĐM — Không cộng trùng lương chờ',
    paid: false,
  },
];

function getNowVietnamHhMm(): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const hh = parts.find((p) => p.type === 'hour')?.value ?? '06';
  const mm = parts.find((p) => p.type === 'minute')?.value ?? '00';
  return `${hh}:${mm}`;
}

export function WorkerPortal() {
  const { user, authMode, quickSwitch, openPinModal, openChangePinModal, logout, refreshSession } =
    useAuth();
  const toast = useToast();

  // Navigation & Modals
  const [activeTab, setActiveTab] = useState<WorkerTab>('REPORT');
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [telegramModalOpen, setTelegramModalOpen] = useState(false);
  const [drawingModalOpen, setDrawingModalOpen] = useState(false);
  const [faiTargetPo, setFaiTargetPo] = useState<PurchaseOrderInfo | null>(null);
  const [activePicker, setActivePicker] = useState<PickerKind>(null);
  const [guideModalOpen, setGuideModalOpen] = useState(false);
  const [selectedCustomerFilter, setSelectedCustomerFilter] = useState<string>('ALL');
  const [isCustomerDropdownOpen, setIsCustomerDropdownOpen] = useState(false);
  const [editingLog, setEditingLog] = useState<ProductionLogDto | null>(null);
  const [deletingLogId, setDeletingLogId] = useState<number | null>(null);

  // Bootstrap & Network State
  const [bootstrap, setBootstrap] = useState<BootstrapPayload | null>(() => getFallbackBootstrap());
  const [loadingBootstrap, setLoadingBootstrap] = useState(false);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine !== false : true
  );
  const [outboxItems, setOutboxItems] = useState<QueuedOfflineReport[]>(() => getOfflineOutbox());
  const [syncingOutbox, setSyncingOutbox] = useState(false);

  // Form Core Selections
  const [selectedPoId, setSelectedPoId] = useState<string>('PO485-01');
  const [selectedSpId, setSelectedSpId] = useState<string>('SP058');
  const [selectedNcId, setSelectedNcId] = useState<string>('NC098');
  const [machineName, setMachineName] = useState<string>('Máy Tiện CNC 1');
  const [machineMode, setMachineMode] = useState<'FIRST' | 'SECOND'>('FIRST');

  // Quantities & Quality
  const [okQty, setOkQty] = useState<number>(0);
  const [reworkQty, setReworkQty] = useState<number>(0);
  const [scrapQty, setScrapQty] = useState<number>(0);
  const [defectType, setDefectType] = useState<string>('Lỗi Phôi Đúc / Nguyên liệu');
  const [damageValue, setDamageValue] = useState<number>(0);
  const [isDamageDirty, setIsDamageDirty] = useState<boolean>(false);
  const [selfCheckOk, setSelfCheckOk] = useState<boolean>(true);

  // Progressive Disclosure Sections
  const [openStopSection, setOpenStopSection] = useState<boolean>(false);
  const [openShiftSection, setOpenShiftSection] = useState<boolean>(false);
  const [openToolSection, setOpenToolSection] = useState<boolean>(false);
  const [openPhotoSection, setOpenPhotoSection] = useState<boolean>(false);

  // Shift, Date, OT & Lights-Out
  const [workDate, setWorkDate] = useState<string>(() => getShiftProductionWorkDate(new Date()));
  const [shiftType, setShiftType] = useState<string>('Ca 1 (Sáng 06h-14h)');
  const [startTime, setStartTime] = useState<string>('06:00');
  const [endTime, setEndTime] = useState<string>('14:00');
  const [overtimeMinutes, setOvertimeMinutes] = useState<number>(0);
  const [isLightsOut, setIsLightsOut] = useState<boolean>(false);

  // Persistent Stop Timer & Live Run Timer
  const [stopMinutes, setStopMinutes] = useState<number>(0);
  const [stopReason, setStopReason] = useState<string>('Không có dừng máy');
  const [stopTimer, setStopTimer] = useState<StopTimerState>(() =>
    loadStopTimerFromStorage(STOP_TIMER_STORAGE_KEY)
  );
  const [runTimer, setRunTimer] = useState<StopTimerState>(() =>
    loadStopTimerFromStorage(RUN_TIMER_STORAGE_KEY)
  );
  const [clockTick, setClockTick] = useState<number>(() => Date.now());

  // Cutting Tool & 1-for-1 Swap
  const [toolCode, setToolCode] = useState<string>('T03');
  const [toolEdgesState, setToolEdgesState] = useState<ToolEdgesState>({
    edgesUsed: 0,
    isEdgesDirty: false,
  });
  const [oldInsertReturned, setOldInsertReturned] = useState<boolean>(true);
  const [swapReason, setSwapReason] = useState<string>('Mòn hết cạnh cắt chuẩn');
  const [swappingTool, setSwappingTool] = useState<boolean>(false);

  // Photo, Lot & Handover Note
  const [photoBase64, setPhotoBase64] = useState<string>('');
  const [compressingPhoto, setCompressingPhoto] = useState<boolean>(false);
  const [materialLot, setMaterialLot] = useState<string>('');

  // ==================== DAILY PLAN AUTO-SUGGESTION FOR ACTIVE WORKER ====================
  const [dailyPlanRows, setDailyPlanRows] = useState<DailyPlanRow[]>(() =>
    getFallbackDailyPlan(getShiftProductionWorkDate(new Date()))
  );
  const [currentSelectedPlanIndex, setCurrentSelectedPlanIndex] = useState<number>(0);
  const [mobilizedTaskInfo, setMobilizedTaskInfo] = useState<{
    poId: string;
    ncId: string;
    productName: string;
    opName: string;
    machineName: string;
    source: 'QR' | 'MANUAL';
  } | null>(null);
  const lastAutoSelectedWorkerRef = useRef<string>('');
  const appliedPlanRowKeyRef = useRef<string>('');
  const lastActiveWorkerIdRef = useRef<string>('');
  const hasUserModifiedSelectionRef = useRef<boolean>(false);
  const hasUserModifiedQtyRef = useRef<boolean>(false);
  const okQtyRef = useRef<number>(0);
  okQtyRef.current = okQty;

  useEffect(() => {
    let active = true;
    async function loadPlan() {
      let loadedRows: DailyPlanRow[] = [];

      // 1. Check local custom-saved plan first
      const localRows = getFallbackDailyPlan(workDate);

      // 2. Try Cloud (Supabase + Google Apps Script Cloud)
      if (isSupabaseConnected()) {
        try {
          const sbRows = await fetchDailyPlanFromSupabase(workDate);
          if (active && sbRows && sbRows.length > 0) {
            loadedRows = sbRows;
            saveFallbackDailyPlan(workDate, sbRows);
          }
        } catch (e) {
          console.warn('Supabase fetch daily plan error in WorkerPortal:', e);
        }
      }

      // 3. Fallback to localStorage / apiClient endpoint (WorkerPortal is read-only for daily plan, NEVER pushes/overwrites plan to Cloud)
      if (loadedRows.length === 0 && localRows.length > 0) {
        loadedRows = localRows;
      }
      if (loadedRows.length === 0) {
        try {
          const res = await apiClient.get<{ success: boolean; rows: DailyPlanRow[] }>(
            `/schedules/daily?date=${encodeURIComponent(workDate)}`
          );
          if (active && res.rows && res.rows.length > 0) {
            loadedRows = res.rows;
          }
        } catch { }
      }

      if (active) {
        setDailyPlanRows(loadedRows);
      }
    }
    void loadPlan();

    // Auto-reload plan on worker's phone when manager updates plan on PC
    const unsub = subscribeSupabaseDailyPlanChanges(() => {
      void loadPlan();
    });

    return () => {
      active = false;
      if (unsub) unsub();
    };
  }, [workDate]);

  const myPlanRows = useMemo(() => {
    if (!user?.name || dailyPlanRows.length === 0) return [];
    const cleanUser = user.name.trim().toLowerCase();
    return dailyPlanRows.filter((r) => {
      const wName = (r.workerName || '').trim().toLowerCase();
      return (
        wName === cleanUser ||
        cleanUser.includes(wName) ||
        wName.includes(cleanUser)
      );
    });
  }, [user?.name, dailyPlanRows]);

  const primaryPlanRow = useMemo(() => {
    return myPlanRows.find((r) => !r.note || !/ghép 2 máy|\+0\.33/i.test(r.note)) || myPlanRows[0];
  }, [myPlanRows]);

  const secondaryPlanRow = useMemo(() => {
    return myPlanRows.find((r) => r.note && /ghép 2 máy|\+0\.33/i.test(r.note)) || (myPlanRows.length > 1 ? myPlanRows[1] : null);
  }, [myPlanRows]);

  const applyPlanRowSelection = useCallback(
    (planRow: DailyPlanRow, silent = false) => {
      // NEVER let background silent auto-plan overwrite a product/operation that the worker has manually chosen!
      if (silent && hasUserModifiedSelectionRef.current) {
        return;
      }

      // 1. Machine:
      if (planRow.machineName) {
        setMachineName(planRow.machineName);
      }

      // 2. PO (Only match POs with the exact same product name, otherwise use PO-THEO-KH so a differently named PO never hijacks productName):
      let targetPoId = (planRow as any).poId || '';
      const ordList =
        bootstrap?.ordersList && bootstrap.ordersList.length > 0
          ? bootstrap.ordersList
          : FALLBACK_ORDERS;
      if (!targetPoId && planRow.productName) {
        const cleanPName = planRow.productName.trim().toLowerCase();
        // Priority 1: Open/active orders with exact product name and remaining quantity
        const openPos = ordList
          .filter(
            (p) =>
              p.productName.trim().toLowerCase() === cleanPName &&
              p.status !== '✅ Đã giao đủ' &&
              (p.remainQty ?? (p.qtyPo - (p.deliveredQty || 0))) > 0
          )
          .sort((a, b) => (a.dueDate || '9999-12-31').localeCompare(b.dueDate || '9999-12-31'));
        if (openPos.length > 0) {
          targetPoId = openPos[0].poId;
        } else {
          // Priority 2: Any open order with exact product name
          const anyActive = ordList
            .filter(
              (p) =>
                p.productName.trim().toLowerCase() === cleanPName &&
                p.status !== '✅ Đã giao đủ'
            )
            .sort((a, b) => (a.dueDate || '9999-12-31').localeCompare(b.dueDate || '9999-12-31'));
          if (anyActive.length > 0) {
            targetPoId = anyActive[0].poId;
          } else {
            // Priority 3: Any matching order with exact product name
            const anyMatch = ordList
              .filter((p) => p.productName.trim().toLowerCase() === cleanPName)
              .sort((a, b) => (b.dueDate || '').localeCompare(a.dueDate || ''))[0];
            if (anyMatch) targetPoId = anyMatch.poId;
          }
        }
      }
      if (targetPoId) {
        setSelectedPoId(targetPoId);
        const poObj = ordList.find((p) => p.poId === targetPoId);
        if (poObj?.materialLot) setMaterialLot(poObj.materialLot);
      } else {
        setSelectedPoId('PO-THEO-KH');
      }

      // 2b. Product / Drawing (Set selectedSpId directly from matched product):
      const prodList =
        bootstrap?.products && bootstrap.products.length > 0
          ? bootstrap.products
          : FALLBACK_PRODUCTS;
      if (planRow.productName) {
        const cleanPName = planRow.productName.trim().toLowerCase();
        let matchedProd =
          prodList.find((p) => p.productName.trim().toLowerCase() === cleanPName) ||
          (planRow.spId ? prodList.find((p) => p.spId === planRow.spId && p.productName.trim().toLowerCase() === cleanPName) : undefined);
        if (!matchedProd && cleanPName.length >= 6) {
          matchedProd = prodList.find(
            (p) =>
              p.productName.trim().length >= 6 &&
              (p.productName.toLowerCase().includes(cleanPName) ||
                cleanPName.includes(p.productName.toLowerCase()))
          );
        }
        if (!matchedProd && cleanPName.includes('crmining')) {
          matchedProd = prodList.find((p) => p.productName.toLowerCase().includes('crmining'));
        }
        if (matchedProd) {
          setSelectedSpId(matchedProd.spId);
        }
      }

      // 3. Operation (Match accurately by BOTH Product and Operation Name):
      const opList =
        bootstrap?.operations && bootstrap.operations.length > 0
          ? bootstrap.operations
          : FALLBACK_OPERATIONS;
      let matchedOp: OperationMeta | undefined;

      // 3a. Exact ncId match if specified in plan AND its productName matches planRow.productName
      if (planRow.ncId) {
        const byId = opList.find((o) => o.ncId.toLowerCase() === planRow.ncId!.toLowerCase());
        if (
          byId &&
          (!planRow.productName ||
            byId.productName.trim().toLowerCase() === planRow.productName.trim().toLowerCase() ||
            byId.productName.toLowerCase().includes(planRow.productName.trim().toLowerCase()) ||
            planRow.productName.trim().toLowerCase().includes(byId.productName.toLowerCase()))
        ) {
          matchedOp = byId;
        }
      }

      // 3b. Match BOTH productName AND opName (CRITICAL for multiple parts sharing same opName)
      if (!matchedOp && planRow.productName) {
        const cleanPlanProd = planRow.productName.trim().toLowerCase();
        const cleanPlanOp = (planRow.opName || '').trim().toLowerCase();

        // 1st: Exact product name + op (with support for CRMINING keyword)
        matchedOp = opList.find((o) => {
          const oProd = (o.productName || '').trim().toLowerCase();
          const oOp = (o.opName || '').trim().toLowerCase();
          const prodExact =
            oProd === cleanPlanProd ||
            (cleanPlanProd.includes('crmining') && oProd.includes('crmining'));
          const opMatch =
            !cleanPlanOp || oOp === cleanPlanOp || oOp.includes(cleanPlanOp) || cleanPlanOp.includes(oOp);
          return prodExact && opMatch;
        });

        // 2nd: Exact product name (any op for this exact product)
        if (!matchedOp) {
          matchedOp = opList.find((o) => (o.productName || '').trim().toLowerCase() === cleanPlanProd);
        }

        // 3rd: Safe fuzzy product name (only when both strings are >= 6 chars) + op
        if (!matchedOp && cleanPlanProd.length >= 6) {
          matchedOp = opList.find((o) => {
            const oProd = (o.productName || '').trim().toLowerCase();
            if (oProd.length < 6) return false;
            const oOp = (o.opName || '').trim().toLowerCase();
            const prodFuzzy =
              oProd.includes(cleanPlanProd) ||
              cleanPlanProd.includes(oProd) ||
              (cleanPlanProd.includes('crmining') && oProd.includes('crmining'));
            const opMatch =
              !cleanPlanOp || oOp === cleanPlanOp || oOp.includes(cleanPlanOp) || cleanPlanOp.includes(oOp);
            return prodFuzzy && opMatch;
          });
        }
      }

      // 3c. Ad-hoc/custom tasks: Ensure on-the-fly Op & Product exist (NEVER match an unrelated product by opName alone!)
      if (!matchedOp && (planRow.productName || planRow.opName)) {
        const cust = planRow.customer || 'Vico - Nội bộ / Khách lẻ';
        const pName = planRow.productName || 'Sản phẩm cơ khí';
        const oName = planRow.opName || 'Gia công theo yêu cầu';
        matchedOp = ensureOperationExists(
          cust,
          pName,
          oName,
          planRow.machineName,
          planRow.spId,
          planRow.ncId
        );
      }

      if (matchedOp) {
        setSelectedNcId(matchedOp.ncId);
        if (matchedOp.spId) setSelectedSpId(matchedOp.spId);
        if (matchedOp.toolCode) setToolCode(matchedOp.toolCode);
        setToolEdgesState(
          syncAutoToolEdges(
            { edgesUsed: 0, isEdgesDirty: false },
            okQtyRef.current > 0 ? okQtyRef.current : 1,
            matchedOp.stdEdgesPerPcs,
            true
          )
        );

        setBootstrap((prev) => {
          if (!prev) return prev;
          const hasOp = prev.operations.some((o) => o.ncId === matchedOp!.ncId);
          const hasProd = prev.products.some((p) => p.spId === matchedOp!.spId);
          if (hasOp && hasProd) return prev;
          const ops = hasOp ? prev.operations : [matchedOp!, ...prev.operations];
          const prods = hasProd
            ? prev.products
            : [ensureProductExists(matchedOp!.customer, matchedOp!.productName, matchedOp!.spId), ...prev.products];
          return {
            ...prev,
            operations: ops,
            products: prods,
          };
        });
      }

      // 4. Shift & Machine Mode:
      if (planRow.shiftType) {
        const matchedShift = SHIFT_OPTIONS.find((s) => s.value.startsWith(planRow.shiftType));
        if (matchedShift) setShiftType(matchedShift.value);
      }
      if (planRow.note && /ghép 2 máy|\+0\.33/i.test(planRow.note)) {
        setMachineMode('SECOND');
      } else {
        setMachineMode('FIRST');
      }

      // 5. Quantity:
      // NEVER overwrite okQty if the worker has already typed a quantity, and NEVER auto-fill plannedQty on silent background load!
      const pIdx = myPlanRows.findIndex(
        (r) =>
          r === planRow ||
          (r.machineName === planRow.machineName && r.productName === planRow.productName)
      );
      const effectiveIdx = pIdx >= 0 ? pIdx : 0;
      if (pIdx >= 0) setCurrentSelectedPlanIndex(pIdx);
      if (user?.workerId) {
        appliedPlanRowKeyRef.current = `${user.workerId}_${workDate}_${planRow.machineName}_${planRow.productName || planRow.opName}_${effectiveIdx}`;
      }

      if (!silent) {
        toast.success(
          `⚡ Đã chuyển sang: ${planRow.machineName || 'Máy'} · ${planRow.productName || planRow.opName || 'Kế hoạch'}`
        );
      }
    },
    [bootstrap?.operations, bootstrap?.ordersList, bootstrap?.products, myPlanRows, toast, user?.workerId, workDate]
  );

  // Auto-fill from plan whenever worker logs in or date changes
  useEffect(() => {
    if (user?.workerId && user.workerId !== lastActiveWorkerIdRef.current) {
      lastActiveWorkerIdRef.current = user.workerId;
      appliedPlanRowKeyRef.current = '';
      hasUserModifiedSelectionRef.current = false;
      hasUserModifiedQtyRef.current = false;
    }
  }, [user?.workerId]);

  useEffect(() => {
    // If worker has manually selected a product/operation or is on an off-plan task, NEVER auto-overwrite!
    if (currentSelectedPlanIndex === -1 || hasUserModifiedSelectionRef.current) {
      return;
    }
    if (myPlanRows.length > 0 && user?.workerId) {
      const activeIdx =
        currentSelectedPlanIndex >= 0 && currentSelectedPlanIndex < myPlanRows.length
          ? currentSelectedPlanIndex
          : 0;
      const targetPlan = myPlanRows[activeIdx];
      const planKey = `${user.workerId}_${workDate}_${targetPlan.machineName}_${targetPlan.productName || targetPlan.opName}_${activeIdx}`;
      if (appliedPlanRowKeyRef.current !== planKey) {
        appliedPlanRowKeyRef.current = planKey;
        applyPlanRowSelection(targetPlan, true);
      }
    }
  }, [myPlanRows, user?.workerId, workDate, applyPlanRowSelection, currentSelectedPlanIndex]);
  const [handoverNote, setHandoverNote] = useState<string>('');

  // Server Live Preview, Submit Idempotency & Tab 2 Filter
  const [serverPreview, setServerPreview] = useState<{
    payroll: PayrollCalcResult;
    warnings: string[];
  } | null>(null);
  const [todayOverrideIncome, setTodayOverrideIncome] = useState<number | null>(null);
  const [pendingRecordUid, setPendingRecordUid] = useState<string>(() =>
    generateIdempotentRecordUid('NC098')
  );
  const [submittingReport, setSubmittingReport] = useState<boolean>(false);
  const [ordersFilter, setOrdersFilter] = useState<'ALL' | 'PENDING_FAI' | 'SCHEDULE'>('ALL');
  const [ordersSearch, setOrdersSearch] = useState<string>('');
  const initializedSelectionRef = useRef<boolean>(false);
  const [cloudConnected, setCloudConnected] = useState<boolean>(() => isSupabaseConnected());
  const [cloudModalOpen, setCloudModalOpen] = useState<boolean>(false);
  const [cloudInputLink, setCloudInputLink] = useState<string>('');

  // Subscribe online/offline & outbox
  useEffect(() => {
    const unsub = subscribeOfflineOutbox((items) => setOutboxItems(items));
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      unsub();
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Tick 1s when either stopTimer or runTimer is running
  useEffect(() => {
    if (!stopTimer.isRunning && !runTimer.isRunning) return;
    const id = window.setInterval(() => setClockTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [stopTimer.isRunning, runTimer.isRunning]);

  // Persist timers whenever changed
  useEffect(() => {
    saveStopTimerToStorage(stopTimer, STOP_TIMER_STORAGE_KEY);
  }, [stopTimer]);

  useEffect(() => {
    saveStopTimerToStorage(runTimer, RUN_TIMER_STORAGE_KEY);
  }, [runTimer]);

  const loadBootstrapData = useCallback(
    async (silent = false) => {
      if (!silent) setLoadingBootstrap(true);
      try {
        // Always fetch Cloud logs (Supabase + Google Apps Script Cloud)
        let cloudLogs: ProductionLogDto[] = [];
        try {
          const sbLogs = await fetchLogsFromSupabase(!silent);
          if (sbLogs && sbLogs.length > 0) {
            cloudLogs = sbLogs;
            syncClientStoredLogsWithCloud(sbLogs);
          }
        } catch (sbErr) {
          console.warn('Cloud fetch logs error in WorkerPortal:', sbErr);
        }

        const data = await apiClient.get<BootstrapPayload>('/bootstrap');
        const localFallback = getAllFallbackLogs();
        const combinedMap = new Map<string, ProductionLogDto>();
        for (const l of [...cloudLogs, ...localFallback, ...(data.recentLogs || [])]) {
          if (!l || (!l.workerName && !l.workerId) || l.isVoided === 1) continue;
          const k = String(l.recordUid || l.id);
          if (!combinedMap.has(k)) combinedMap.set(k, l);
        }
        const mergedList = Array.from(combinedMap.values()).sort((a, b) => {
          const dA = String(a.workDate || '').slice(0, 10);
          const dB = String(b.workDate || '').slice(0, 10);
          if (dA !== dB) return dB.localeCompare(dA);
          const tA = new Date(a.createdAt || a.workDate).getTime() || 0;
          const tB = new Date(b.createdAt || b.workDate).getTime() || 0;
          if (tA !== tB) return tB - tA;
          return (Number(b.id) || 0) - (Number(a.id) || 0);
        });
        data.recentLogs = mergedList;

        // Recalculate todayAccumulated for active user from mergedList so edits/voids are immediately reflected
        if (user?.workerId) {
          const targetDate = getShiftProductionWorkDate(new Date());
          let userTodaySum = 0;
          for (const l of mergedList) {
            if (l.workerId === user.workerId && !l.isVoided) {
              const eff = getLogEffectiveWorkDate(l);
              if (eff === targetDate) {
                userTodaySum += Number(l.income ?? l.batchCost ?? (l as any).turnTotalIncome ?? 0);
              }
            }
          }
          data.todayAccumulated = {
            ...(data.todayAccumulated || {}),
            [user.workerId]: userTodaySum,
          };
        }

        // Preserve any custom or newly added operations and products in FALLBACK_OPERATIONS
        const allOpsMap = new Map<string, OperationMeta>();
        for (const o of (data.operations || [])) allOpsMap.set(o.ncId.toLowerCase(), o);
        for (const o of FALLBACK_OPERATIONS) {
          if (!allOpsMap.has(o.ncId.toLowerCase())) allOpsMap.set(o.ncId.toLowerCase(), o);
        }
        data.operations = Array.from(allOpsMap.values());

        const allProdsMap = new Map<string, ProductMeta>();
        for (const p of (data.products || [])) allProdsMap.set(p.spId.toLowerCase(), p);
        for (const p of FALLBACK_PRODUCTS) {
          if (!allProdsMap.has(p.spId.toLowerCase())) allProdsMap.set(p.spId.toLowerCase(), p);
        }
        data.products = Array.from(allProdsMap.values());

        setBootstrap(data);
        setTodayOverrideIncome(null);

        // ONLY initialize form selections on the very first fresh load, NEVER during background polling (silent) or after user already interacted
        if (!silent && !initializedSelectionRef.current && !hasUserModifiedSelectionRef.current && data.operations.length > 0) {
          initializedSelectionRef.current = true;
          setWorkDate(getShiftProductionWorkDate(new Date()));

          // Check URL ?qr=... first
          const urlQr =
            typeof window !== 'undefined'
              ? new URLSearchParams(window.location.search).get('qr')
              : null;
          if (urlQr) {
            const parsed = parseTravelerQrPayload(urlQr);
            const resolved = resolveQrToShopfloorSelection(
              parsed,
              data.ordersList,
              data.operations
            );
            if (resolved) {
              setSelectedPoId(resolved.poId);
              if (resolved.spId) setSelectedSpId(resolved.spId);
              setSelectedNcId(resolved.ncId);
              if (resolved.defaultMachine) setMachineName(resolved.defaultMachine);
              if (resolved.toolCode) setToolCode(resolved.toolCode);
              const matchedOp = data.operations.find((o) => o.ncId === resolved.ncId);
              if (matchedOp) {
                setToolEdgesState(
                  syncAutoToolEdges(
                    { edgesUsed: 0, isEdgesDirty: false },
                    0,
                    matchedOp.stdEdgesPerPcs,
                    true
                  )
                );
              }
              return;
            }
          }

          // Priority: If worker already has tasks assigned in daily plan today, auto-select their first plan task!
          const targetDate = data.vietnamToday || workDate;
          const todayPlan = getFallbackDailyPlan(targetDate);
          const cleanName = (user?.name || '').trim().toLowerCase();
          const workerPlan =
            (myPlanRows.length > 0 ? myPlanRows[0] : null) ||
            todayPlan.find((r) => {
              const w = (r.workerName || '').trim().toLowerCase();
              return w === cleanName || cleanName.includes(w) || w.includes(cleanName);
            }) || null;

          if (workerPlan) {
            applyPlanRowSelection(workerPlan, true);
          } else {
            // Default initial selection only if worker has no assigned plan tasks
            const defaultPo =
              data.ordersList.find((p) => p.poId === 'PO485-01') ||
              data.ordersList.find((p) => p.spId && p.remainQty > 0) ||
              data.ordersList[0];

            if (defaultPo) {
              setSelectedPoId(defaultPo.poId);
              setMaterialLot(defaultPo.materialLot || '');
              const defaultOp =
                (defaultPo.spId
                  ? data.operations.find((o) => o.spId === defaultPo.spId)
                  : undefined) || data.operations[0];
              if (defaultOp) {
                setSelectedSpId(defaultOp.spId);
                setSelectedNcId(defaultOp.ncId);
                setMachineName(defaultOp.defaultMachine || data.machines[0]?.name || 'Máy Tiện CNC 1');
                setToolCode(defaultOp.toolCode || '');
                setToolEdgesState(
                  syncAutoToolEdges(
                    { edgesUsed: 0, isEdgesDirty: false },
                    0,
                    defaultOp.stdEdgesPerPcs,
                    true
                  )
                );
              }
            }
          }
        }
      } catch (err: any) {
        const errMsg = String(err?.message || '');
        if (errMsg.includes('Strict PIN') || errMsg.includes('401')) {
          openPinModal();
        } else if (!silent) {
          toast.warning(
            errMsg || 'Đang dùng chế độ ngoại tuyến — bạn vẫn có thể nhập phiếu chờ đồng bộ.'
          );
        }
      } finally {
        setLoadingBootstrap(false);
      }
    },
    [toast, openPinModal]
  );

  useEffect(() => {
    void loadBootstrapData(false);
    const pollTimer = setInterval(() => {
      void loadBootstrapData(true);
    }, 25000);

    const unsubSb = subscribeSupabaseLogChanges(() => {
      void loadBootstrapData(true);
    });

    const onReportSubmitted = () => {
      void loadBootstrapData(true);
    };
    window.addEventListener('gcck:report-submitted', onReportSubmitted);
    window.addEventListener('storage', onReportSubmitted);

    return () => {
      clearInterval(pollTimer);
      if (unsubSb) unsubSb();
      window.removeEventListener('gcck:report-submitted', onReportSubmitted);
      window.removeEventListener('storage', onReportSubmitted);
    };
  }, [loadBootstrapData, user?.workerId]);

  const ordersList = bootstrap?.ordersList ?? [];
  const productsList = bootstrap?.products ?? [];
  const operationsList = bootstrap?.operations ?? [];
  const machinesList = bootstrap?.machines ?? [];
  const toolsList = bootstrap?.toolsList ?? [];
  const schedulesList = bootstrap?.schedules ?? [];

  const customerStats = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of productsList) {
      const c = (p.customer || 'Khách lẻ').trim();
      counts.set(c, (counts.get(c) || 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([customer, count]) => ({ customer, count }))
      .sort((a, b) => b.count - a.count);
  }, [productsList]);

  // Fast lookup map of PO product names and drawing aliases by spId
  const spAliasesMap = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const po of ordersList) {
      if (!po.spId) continue;
      const key = po.spId.trim().toUpperCase();
      if (!map.has(key)) map.set(key, []);
      const cur = map.get(key)!;
      if (po.productName && !cur.includes(po.productName)) cur.push(po.productName);
      if (po.contractRef && !cur.includes(po.contractRef)) cur.push(po.contractRef);
    }
    return map;
  }, [ordersList]);

  const selectedPo = useMemo(
    () =>
      selectedPoId === 'PO-THEO-KH'
        ? null
        : ordersList.find((p) => p.poId === selectedPoId) ?? null,
    [ordersList, selectedPoId]
  );

  const selectedOp = useMemo(
    () =>
      selectedNcId === 'NC_STOP'
        ? null
        : operationsList.find((o) => o.ncId === selectedNcId) ?? null,
    [operationsList, selectedNcId]
  );

  const selectedProduct = useMemo(() => {
    if (selectedSpId) {
      const direct = productsList.find((p) => p.spId === selectedSpId);
      if (direct) return direct;
    }
    const sp = selectedOp?.spId || selectedPo?.spId;
    return productsList.find((p) => p.spId === sp) ?? null;
  }, [productsList, selectedSpId, selectedOp?.spId, selectedPo?.spId]);

  const activeProductName = useMemo(() => {
    if (
      selectedProduct?.productName &&
      (!selectedOp || !selectedOp.spId || selectedOp.spId === selectedProduct.spId)
    ) {
      return selectedProduct.productName;
    }
    return (
      selectedOp?.productName ||
      selectedProduct?.productName ||
      selectedPo?.productName ||
      ''
    );
  }, [selectedProduct, selectedOp, selectedPo]);

  const activeCustomerName = useMemo(() => {
    if (
      selectedProduct?.customer &&
      (!selectedOp || !selectedOp.spId || selectedOp.spId === selectedProduct.spId)
    ) {
      return selectedProduct.customer;
    }
    return (
      selectedOp?.customer ||
      selectedProduct?.customer ||
      selectedPo?.customer ||
      'Vico - Nội bộ / Khách lẻ'
    );
  }, [selectedProduct, selectedOp, selectedPo]);

  const selectedMachine = useMemo(
    () =>
      machinesList.find((m) => m.name.toLowerCase() === machineName.toLowerCase()) ??
      machinesList[0] ??
      null,
    [machinesList, machineName]
  );

  const selectedTool = useMemo(
    () => toolsList.find((t) => t.code === toolCode) ?? null,
    [toolsList, toolCode]
  );

  // Multi-Worker & Multi-Shift Accumulation tracking for the selected Operation
  const currentOpLogs = useMemo(() => {
    const all = bootstrap?.recentLogs ?? [];
    if (!selectedNcId || selectedNcId === 'NC_STOP') return [];
    return all.filter((l) => {
      if (l.isVoided) return false;
      const matchOp = l.ncId === selectedNcId;
      const matchPo = !selectedPoId || selectedPoId === 'PO-THEO-KH' || l.poId === selectedPoId;
      return matchOp && matchPo;
    });
  }, [bootstrap?.recentLogs, selectedNcId, selectedPoId]);

  const accumulatedOpOk = useMemo(() => {
    return currentOpLogs.reduce((sum, l) => sum + (Number(l.okQty) || 0), 0);
  }, [currentOpLogs]);

  // Preferred machine(s) for the current product (especially Win-Win)
  const preferredMachines = useMemo(() => {
    const pName = selectedOp?.productName || selectedProduct?.productName || selectedPo?.productName;
    return getWinWinPreferredMachines(pName);
  }, [selectedOp?.productName, selectedProduct?.productName, selectedPo?.productName]);

  const targetOpQty = useMemo(() => {
    if (selectedPo && selectedPo.qtyPo > 0) return selectedPo.qtyPo;
    return 1.0;
  }, [selectedPo]);

  // Sync auto tool edges when okQty changes ONLY if !isEdgesDirty
  useEffect(() => {
    const stdEdges = selectedOp?.stdEdgesPerPcs ?? 0;
    setToolEdgesState((prev) => syncAutoToolEdges(prev, okQty, stdEdges, false));
  }, [okQty, selectedOp?.stdEdgesPerPcs]);

  // Auto-suggest scrap damage value when scrapQty > 0 and !isDamageDirty
  useEffect(() => {
    if (scrapQty <= 0) {
      if (!isDamageDirty) setDamageValue(0);
      return;
    }
    if (!isDamageDirty) {
      setDamageValue(estimateScrapDamageValue(scrapQty, selectedOp));
    }
  }, [scrapQty, selectedOp, isDamageDirty]);

  // Apply operation change helper (resets isEdgesDirty cleanly)
  const applyOperationSelection = useCallback(
    (op: OperationMeta, nextPoId?: string) => {
      setSelectedNcId(op.ncId);
      if (op.spId) setSelectedSpId(op.spId);
      if (nextPoId !== undefined) {
        setSelectedPoId(nextPoId);
        const poObj = ordersList.find((p) => p.poId === nextPoId);
        if (poObj?.materialLot) setMaterialLot(poObj.materialLot);
      } else {
        const cleanOpProd = (op.productName || '').trim().toLowerCase();
        // Only match a PO if its productName matches the selected operation's productName
        const matchingPo =
          ordersList
            .filter(
              (p) =>
                cleanOpProd &&
                p.productName?.trim().toLowerCase() === cleanOpProd &&
                p.status !== '✅ Đã giao đủ' &&
                p.remainQty > 0
            )
            .sort((a, b) => (a.dueDate || '9999-12-31').localeCompare(b.dueDate || '9999-12-31'))[0] ||
          ordersList
            .filter(
              (p) =>
                cleanOpProd &&
                p.productName?.trim().toLowerCase() === cleanOpProd &&
                p.status !== '✅ Đã giao đủ'
            )
            .sort((a, b) => (a.dueDate || '9999-12-31').localeCompare(b.dueDate || '9999-12-31'))[0] ||
          ordersList.find(
            (p) => cleanOpProd && p.productName?.trim().toLowerCase() === cleanOpProd
          );
        if (matchingPo) {
          setSelectedPoId(matchingPo.poId);
          if (matchingPo.materialLot) setMaterialLot(matchingPo.materialLot);
        } else {
          setSelectedPoId('PO-THEO-KH');
        }
      }
      const targetProdName = op.productName || selectedProduct?.productName || selectedPo?.productName;
      const prefMachines = getWinWinPreferredMachines(targetProdName);
      if (prefMachines.length > 0) {
        setMachineName((cur) => (cur ? cur : prefMachines[0]));
      } else if (op.defaultMachine) {
        setMachineName((cur) => (cur ? cur : op.defaultMachine));
      }
      if (op.toolCode) setToolCode(op.toolCode);
      setToolEdgesState(
        syncAutoToolEdges({ edgesUsed: 0, isEdgesDirty: false }, okQtyRef.current, op.stdEdgesPerPcs, true)
      );
      setIsDamageDirty(false);
      setPendingRecordUid(generateIdempotentRecordUid(op.ncId));
    },
    [ordersList, selectedProduct?.productName, selectedPo?.productName]
  );

  const handleSelectPo = useCallback(
    (poId: string) => {
      hasUserModifiedSelectionRef.current = true;
      setCurrentSelectedPlanIndex(-1);
      setSelectedPoId(poId);
      if (poId === 'PO-THEO-KH') return;
      const po = ordersList.find((p) => p.poId === poId);
      if (!po) return;
      if (po.materialLot) setMaterialLot(po.materialLot);
      const prefMachines = getWinWinPreferredMachines(po.productName);
      if (prefMachines.length > 0) {
        setMachineName((cur) => (cur ? cur : prefMachines[0]));
      }
      const cleanPoProd = (po.productName || '').trim().toLowerCase();
      const poOps =
        operationsList
          .filter((o) => cleanPoProd && o.productName?.trim().toLowerCase() === cleanPoProd)
          .sort((a, b) => a.stepOrder - b.stepOrder);
      const fallbackSpOps =
        poOps.length > 0
          ? poOps
          : po.spId
          ? operationsList
              .filter((o) => o.spId === po.spId)
              .sort((a, b) => a.stepOrder - b.stepOrder)
          : [];
      if (fallbackSpOps[0]) {
        applyOperationSelection(fallbackSpOps[0], po.poId);
      } else if (po.productName) {
        const ensuredOp = ensureOperationExists(
          po.customer || 'Vico - Nội bộ / Khách lẻ',
          po.productName,
          'G/c hoàn thiện',
          machineName,
          po.spId
        );
        applyOperationSelection(ensuredOp, po.poId);
      }
    },
    [ordersList, operationsList, applyOperationSelection, machineName]
  );

  const handleQuickCustomerSelect = useCallback(
    (customer: string) => {
      hasUserModifiedSelectionRef.current = true;
      setCurrentSelectedPlanIndex(-1);
      setSelectedCustomerFilter(customer);

      const customerProducts = productsList.filter(
        (p) => (p.customer || '').trim().toLowerCase() === customer.trim().toLowerCase()
      );

      if (customerProducts.length > 0) {
        const firstProd = customerProducts[0];
        setSelectedSpId(firstProd.spId);

        const cleanFProd = (firstProd.productName || '').trim().toLowerCase();
        const matchingPo =
          ordersList.find(
            (p) =>
              cleanFProd &&
              p.productName.trim().toLowerCase() === cleanFProd &&
              p.status !== '✅ Đã giao đủ' &&
              p.remainQty > 0
          ) ||
          ordersList.find(
            (p) =>
              cleanFProd &&
              p.productName.trim().toLowerCase() === cleanFProd &&
              p.status !== '✅ Đã giao đủ'
          ) ||
          ordersList.find((p) => cleanFProd && p.productName.trim().toLowerCase() === cleanFProd);
        const targetPoId = matchingPo ? matchingPo.poId : 'PO-THEO-KH';

        const firstOp =
          operationsList
            .filter(
              (o) =>
                (cleanFProd && o.productName?.trim().toLowerCase() === cleanFProd) ||
                o.spId === firstProd.spId
            )
            .sort((a, b) => a.stepOrder - b.stepOrder)[0] ||
          ensureOperationExists(
            firstProd.customer,
            firstProd.productName,
            'G/c hoàn thiện',
            machineName,
            firstProd.spId
          );

        if (firstOp) {
          applyOperationSelection(firstOp, targetPoId);
        } else {
          setSelectedPoId(targetPoId);
        }

        toast.success(
          `✅ Đã chọn nhanh: ${firstProd.productName} (${customer})${customerProducts.length > 1
            ? ` — Có ${customerProducts.length} bản vẽ (chạm ô bản vẽ để đổi nếu cần)`
            : ''
          }`
        );
      } else {
        setActivePicker('PRODUCT');
      }
    },
    [productsList, operationsList, ordersList, applyOperationSelection, toast, machineName]
  );

  const handleQrDetected = useCallback(
    (rawQr: string) => {
      // 1. Check if this is a Cloud Supabase Connect QR
      if (rawQr.includes('sb_url=') && rawQr.includes('sb_key=')) {
        try {
          const u = new URL(rawQr.startsWith('http') ? rawQr : `https://dummy/${rawQr}`);
          const sbUrl = u.searchParams.get('sb_url') || '';
          const sbKey = u.searchParams.get('sb_key') || '';
          if (sbUrl && sbKey) {
            saveStoredSupabaseConfig(sbUrl, sbKey);
            setCloudConnected(true);
            setCloudModalOpen(false);
            toast.success('🎉 Kết nối Supabase Cloud thành công! Điện thoại đã được đồng bộ với Quản đốc.');
            return;
          }
        } catch (err) {
          console.warn('QR cloud parse error:', err);
        }
      }

      const parsed = parseTravelerQrPayload(rawQr);
      if (!parsed.valid) {
        toast.error(`Mã QR không đúng chuẩn GCCK: "${rawQr}"`);
        return;
      }
      const resolved = resolveQrToShopfloorSelection(parsed, ordersList, operationsList);
      if (!resolved) {
        toast.warning(
          `Đã đọc mã ${parsed.poId}${parsed.ncId ? ` / ${parsed.ncId}` : ''} nhưng không tìm thấy trong danh mục hiện tại.`
        );
        return;
      }

      const op = operationsList.find((o) => o.ncId === resolved.ncId);

      // Mark as mobilized off-plan task so plan auto-fill does not overwrite it
      setCurrentSelectedPlanIndex(-1);
      setMobilizedTaskInfo({
        poId: resolved.poId,
        ncId: resolved.ncId,
        productName: resolved.productName,
        opName: op?.opName || resolved.ncId,
        machineName: resolved.defaultMachine || machineName,
        source: 'QR',
      });
      appliedPlanRowKeyRef.current = `mobilized_${resolved.poId}_${resolved.ncId}`;

      if (op) {
        applyOperationSelection(op, resolved.poId);
      } else {
        setSelectedPoId(resolved.poId);
        setSelectedNcId(resolved.ncId);
      }
      if (resolved.defaultMachine) {
        setMachineName(resolved.defaultMachine);
      }
      setActiveTab('REPORT');

      if (resolved.reconciledWarning) {
        toast.info(resolved.reconciledWarning);
      } else {
        toast.success(
          `⚡ Đã nạp điều động: [${resolved.poId}] ${resolved.ncId} (${resolved.productName})`
        );
      }
    },
    [ordersList, operationsList, applyOperationSelection, toast]
  );

  // Instant Local Payroll Calculation (0ms latency)
  const payrollConfig: SystemPayrollConfig = useMemo(() => {
    const cfg = bootstrap?.config;
    if (!cfg) return DEFAULT_PAYROLL_CONFIG;
    return {
      secondsPerShift: Number(cfg.SECONDS_PER_SHIFT || 28800),
      secondMachineRate: Number(cfg.SECOND_MACHINE_RATE || 0.33),
      mealShift23: Number(cfg.MEAL_SHIFT_2_3 || 20000),
      mealOt2h: Number(cfg.MEAL_OT_2H || 15000),
      mealSunday: Number(cfg.MEAL_SUNDAY || 30000),
      kpiWarningThreshold: Number(cfg.KPI_WARNING_THRESHOLD || 0.85),
    };
  }, [bootstrap?.config]);

  const isSundaySelected = useMemo(() => isVietnamSunday(workDate), [workDate]);

  const localPayroll = useMemo(() => {
    return calculateTurnPayroll(
      {
        workerId: user?.workerId || '',
        salaryMode: user?.salaryMode || 'Khoán 1 + 0.33 máy',
        costPerSec: Number(user?.costPerSec ?? 13.37),
        workDate,
        shiftType,
        startTime,
        endTime,
        overtimeMinutes,
        isSunday: isSundaySelected,
        isLightsOut,
        machineName,
        machineMode,
        machineCostPerHour: Number(selectedMachine?.costPerHour || 250000),
        stdSeconds: Number(selectedOp?.stdSeconds || 0),
        stdEdgesPerPcs: Number(selectedOp?.stdEdgesPerPcs || 0),
        costPerEdge: Number(selectedTool?.costPerEdge ?? selectedOp?.costPerEdge ?? 0),
        edgesUsed: toolEdgesState.isEdgesDirty ? toolEdgesState.edgesUsed : undefined,
        okQty,
        reworkQty,
        scrapQty,
        defectType: scrapQty > 0 ? defectType : '',
        damageValue: scrapQty > 0 ? damageValue : 0,
        stopMinutes,
        stopReason: stopMinutes > 0 ? stopReason : 'Không có dừng máy',
      },
      {},
      payrollConfig
    );
  }, [
    user?.workerId,
    user?.salaryMode,
    user?.costPerSec,
    workDate,
    shiftType,
    startTime,
    endTime,
    overtimeMinutes,
    isSundaySelected,
    isLightsOut,
    machineName,
    machineMode,
    selectedMachine?.costPerHour,
    selectedOp?.stdSeconds,
    selectedOp?.stdEdgesPerPcs,
    selectedOp?.costPerEdge,
    selectedTool?.costPerEdge,
    toolEdgesState,
    okQty,
    reworkQty,
    scrapQty,
    defectType,
    damageValue,
    stopMinutes,
    stopReason,
    payrollConfig,
  ]);

  // Debounced Server Authoritative Preview (syncs prior shift meal/OT/overlap + QC warnings)
  useEffect(() => {
    if (!user || !isOnline) {
      setServerPreview(null);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiClient.post<{ payroll: PayrollCalcResult; warnings: string[] }>(
          '/reports/preview',
          {
            workDate,
            shiftType,
            startTime,
            endTime,
            overtimeMinutes,
            isSunday: isSundaySelected,
            isLightsOut,
            machineName,
            machineMode,
            poId: selectedPoId,
            ncId: selectedNcId || 'NC_STOP',
            toolCode,
            edgesUsed: toolEdgesState.edgesUsed,
            isEdgesDirty: toolEdgesState.isEdgesDirty,
            okQty,
            reworkQty,
            scrapQty,
            defectType: scrapQty > 0 ? defectType : '',
            damageValue: scrapQty > 0 ? damageValue : 0,
            stopMinutes,
            stopReason: stopMinutes > 0 ? stopReason : 'Không có dừng máy',
            selfCheckOk,
          },
          { timeoutMs: 6000 }
        );
        setServerPreview(res);
      } catch {
        setServerPreview(null);
      }
    }, 260);

    return () => window.clearTimeout(timer);
  }, [
    user,
    isOnline,
    workDate,
    shiftType,
    startTime,
    endTime,
    overtimeMinutes,
    isSundaySelected,
    isLightsOut,
    machineName,
    machineMode,
    selectedPoId,
    selectedNcId,
    toolCode,
    toolEdgesState,
    okQty,
    reworkQty,
    scrapQty,
    defectType,
    damageValue,
    stopMinutes,
    stopReason,
    selfCheckOk,
  ]);

  const effectivePayroll = serverPreview?.payroll ?? localPayroll;
  const myTodayIncome = useMemo(() => {
    if (!user) return 0;
    const targetDate = workDate;
    let sumFromLogs = 0;

    const allLogs = [
      ...(bootstrap?.recentLogs || []),
      ...getAllFallbackLogs(),
    ];
    const seenUids = new Set<string>();
    for (const log of allLogs) {
      const uid = log.recordUid || String((log as any).id || '');
      if (uid && seenUids.has(uid)) continue;
      if (uid) seenUids.add(uid);

      if (log.workerId === user.workerId && !log.isVoided) {
        const logEffDate = getLogEffectiveWorkDate(log);
        if (logEffDate === targetDate) {
          sumFromLogs += Number((log as any).income ?? (log as any).batchCost ?? (log as any).turnTotalIncome ?? 0);
        }
      }
    }

    if (outboxItems && Array.isArray(outboxItems)) {
      for (const item of outboxItems) {
        const p = item.payload;
        if (p && p.workerId === user.workerId) {
          const itemDate = p.workDate || getLogEffectiveWorkDate(p as any);
          if (itemDate === targetDate) {
            const op = bootstrap?.operations.find((o) => o.ncId === p.ncId);
            const stdSec = Number(op?.stdSeconds || 0);
            const costPerSec = Number(user.costPerSec || 13.37);
            const estPiece = Math.round(Number(p.okQty || 0) * stdSec * costPerSec);
            sumFromLogs += estPiece;
          }
        }
      }
    }

    if (todayOverrideIncome !== null && todayOverrideIncome !== undefined) {
      return todayOverrideIncome;
    }
    // If worker has records/logs today, the dynamic sumFromLogs is the exact source of truth (including voids/reductions)
    const hasLogsToday = allLogs.some(
      (l) => l.workerId === user.workerId && getLogEffectiveWorkDate(l) === targetDate
    );
    if (hasLogsToday || sumFromLogs > 0) {
      return sumFromLogs;
    }
    const fromBootstrap = Number(bootstrap?.todayAccumulated?.[user.workerId] || 0);
    return Math.max(fromBootstrap, sumFromLogs);
  }, [todayOverrideIncome, user, bootstrap?.todayAccumulated, bootstrap?.recentLogs, outboxItems, workDate]);

  // Shift Handover Alert matching selected machine or PO
  const matchingHandoverAlerts = useMemo(() => {
    const list = bootstrap?.shiftHandoverAlerts ?? [];
    return list.filter(
      (h) =>
        h.machineName.toLowerCase() === machineName.toLowerCase() ||
        (selectedPoId !== 'PO-THEO-KH' && h.poId === selectedPoId)
    );
  }, [bootstrap?.shiftHandoverAlerts, machineName, selectedPoId]);

  // Soft quality & over-PO warnings
  const opDoneSoFar = selectedOp ? Number(bootstrap?.opDoneMap?.[selectedOp.ncId] || 0) : 0;
  const combinedWarnings = useMemo(() => {
    const list = [...(serverPreview?.warnings ?? [])];
    if (selectedPo && okQty > 0 && selectedOp?.isFinalOp === 1) {
      if (selectedPo.finishedQty + okQty > selectedPo.qtyPo) {
        list.push(
          `ℹ️ SL báo cáo (${okQty} SP) làm lệnh ${selectedPo.poId} vượt SL đặt (${selectedPo.finishedQty + okQty}/${selectedPo.qtyPo} SP). Hệ thống sẽ tự động gối đầu sang đơn tiếp theo (ưu tiên ngày gần nhất) hoặc chuyển vào tồn kho đơn cuối.`
        );
      }
    }
    // Cảnh báo định mức ca 8h nếu sản lượng quá thấp và không có giải trình dừng máy
    if (okQty > 0 && effectivePayroll.kpiPct < 100 && stopMinutes === 0) {
      if (effectivePayroll.kpiPct < 50) {
        list.push(
          `🚨 CẢNH BÁO ĐỊNH MỨC CA: Sản lượng dự kiến (${okQty} SP) chỉ đạt ${effectivePayroll.kpiPct}% định mức ca 8h (rất thấp!). Nếu ca làm việc gặp sự cố máy, đứt dây, chờ phôi, mất điện hoặc gá đặt thử mẫu, bạn BẮT BUỘC phải bấm giờ hoặc nhập số phút dừng máy tại mục 'Báo Cáo Sự Cố Dừng Máy' để được bảo lưu lương ca!`
        );
      } else {
        list.push(
          `⚠️ Chưa đạt định mức ca 8h (${effectivePayroll.kpiPct}% < 100%). Nếu có thời gian dừng máy do chờ việc/sự cố hoặc làm ghép 2 máy trong cùng ca, hãy nhập số phút dừng máy để hệ thống bù trừ giờ làm thực tế.`
        );
      }
    }
    return Array.from(new Set(list));
  }, [
    serverPreview?.warnings,
    selectedPo,
    okQty,
    selectedOp?.isFinalOp,
    effectivePayroll.kpiPct,
    stopMinutes,
  ]);

  // Timer Snapshots
  const stopSnap = useMemo(
    () => computeStopTimerElapsed(stopTimer, clockTick),
    [stopTimer, clockTick]
  );
  const runSnap = useMemo(
    () => computeStopTimerElapsed(runTimer, clockTick),
    [runTimer, clockTick]
  );

  // Sample QR Presets enriched with live bootstrap data
  const sampleQrPresets = useMemo<SampleQrPreset[]>(() => {
    const dynamic: SampleQrPreset[] = [];
    const po485 = ordersList.find((p) => p.poId === 'PO485-01');
    const nc098 = operationsList.find((o) => o.ncId === 'NC098');
    const nc274 = operationsList.find((o) => o.ncId === 'NC274');
    if (po485 && nc098) {
      dynamic.push({
        qrPayload: `GCCK|${po485.poId}|${nc098.ncId}`,
        title: `${po485.poId} · ${po485.productName}`,
        subtitle: `${nc098.ncId} — ${nc098.opName} · ${nc098.defaultMachine} (${nc098.stdSeconds}s)`,
        badge: 'Bước 1 WIP',
      });
    }
    if (po485 && nc274) {
      dynamic.push({
        qrPayload: `GCCK|${po485.poId}|${nc274.ncId}`,
        title: `${po485.poId} · ${po485.productName}`,
        subtitle: `${nc274.ncId} — ${nc274.opName} [End] · ${nc274.defaultMachine} (${nc274.stdSeconds}s)`,
        badge: 'Bước Cuối',
      });
    }
    dynamic.push({
      qrPayload: 'GCCK|PO485-01|NC158',
      title: 'GCCK|PO485-01|NC158 · Búa đập VHC-111',
      subtitle: 'NC158 — G/c làm định vị · Máy tiện FUJI (3600s)',
      badge: 'QR Mẫu Test',
    });
    dynamic.push({
      qrPayload: 'GCCK|PO-THEO-KH|NC088',
      title: 'Ống bạc chặn D174x428',
      subtitle: 'NC088 — G/c phay MP NC2 · Máy phay OKK1 (720s)',
      badge: 'Phay CK',
    });
    return dynamic;
  }, [ordersList, operationsList]);

  // Searchable Picker Options
  const pickerConfig = useMemo(() => {
    if (activePicker === 'PO') {
      const opts: PickerOptionItem[] = [
        {
          id: 'PO-THEO-KH',
          primaryText: 'PO-THEO-KH — Gia công lẻ / Theo kế hoạch xưởng',
          secondaryText: 'Dùng cho chi tiết sửa chữa, nội bộ hoặc không gắn PO cố định',
          metaBadge: 'PO-THEO-KH',
          metaVariant: 'purple',
        },
        ...ordersList.map((po) => ({
          id: po.poId,
          primaryText: `${po.productName}`,
          secondaryText: `KH: ${po.customer} · Tiến độ: ${po.finishedQty}/${po.qtyPo} SP · Hạn: ${formatDateVn(po.dueDate)} · Lô: ${po.materialLot || '—'}`,
          metaBadge: po.poId,
          metaVariant: (po.remainQty > 0 && po.dueDate < workDate
            ? 'red'
            : po.remainQty > 0
              ? 'sky'
              : 'emerald') as PickerOptionItem['metaVariant'],
          rightText: po.status,
          searchKeywords: `${po.poId} ${po.customer} ${po.productName} ${po.spId || ''}`,
        })),
      ];
      return {
        title: 'Chọn Lệnh Sản Xuất / Đơn Hàng (PO)',
        subtitle: `Tổng cộng ${ordersList.length} đơn hàng PO trong hệ thống`,
        options: opts,
        selectedId: selectedPoId,
        onSelect: handleSelectPo,
      };
    }

    if (activePicker === 'PRODUCT') {
      const opts: PickerOptionItem[] = productsList.map((prod) => {
        const key = prod.spId ? prod.spId.trim().toUpperCase() : '';
        const aliasesList = key ? spAliasesMap.get(key) || [] : [];
        const aliasText =
          aliasesList.length > 0 ? ` (PO: ${aliasesList.slice(0, 2).join(', ')})` : '';
        return {
          id: prod.spId,
          primaryText: `${prod.productName}${aliasText}`,
          secondaryText: `Khách hàng: ${prod.customer} · Vật liệu: ${prod.matName || 'Thép CK'} · ${prod.opCount || 1} nguyên công`,
          category: prod.customer,
          metaBadge: prod.spId,
          metaVariant: 'sky',
          rightText: prod.opsSummary || '',
          searchKeywords: `${prod.spId} ${prod.customer} ${prod.productName} ${aliasesList.join(' ')} ${prod.matName || ''}`,
        };
      });
      return {
        title: 'Chọn Sản Phẩm / Bản Vẽ Chi Tiết',
        subtitle: `Hiển thị đầy đủ ${productsList.length} bản vẽ chi tiết (không cắt chữ)`,
        options: opts,
        selectedId: selectedProduct?.spId || selectedSpId,
        categoryChips: [
          { label: 'Tất cả KH', value: 'ALL', count: productsList.length },
          ...customerStats.map((c) => ({ label: c.customer, value: c.customer, count: c.count })),
        ],
        categoryTitle: 'Lọc nhanh theo Khách hàng:',
        activeCategory: selectedCustomerFilter,
        onCategoryChange: (cat: string) => setSelectedCustomerFilter(cat),
        onSelect: (spId: string) => {
          hasUserModifiedSelectionRef.current = true;
          setCurrentSelectedPlanIndex(-1);
          setSelectedSpId(spId);
          const prodObj = productsList.find((p) => p.spId === spId);
          const cleanP = (prodObj?.productName || '').trim().toLowerCase();
          // Strict match: operation must match exact productName or exact spId (NEVER jump to another product via spAliasesMap)
          const firstOp =
            operationsList
              .filter((o) => cleanP && o.productName?.trim().toLowerCase() === cleanP)
              .sort((a, b) => a.stepOrder - b.stepOrder)[0] ||
            operationsList
              .filter((o) => spId && o.spId === spId)
              .sort((a, b) => a.stepOrder - b.stepOrder)[0] ||
            (prodObj
              ? ensureOperationExists(
                  prodObj.customer,
                  prodObj.productName,
                  'G/c hoàn thiện',
                  machineName,
                  prodObj.spId
                )
              : undefined);

          // Only match POs with the exact same productName so a differently named PO never overrides the product name
          const matchingPo =
            ordersList
              .filter(
                (p) =>
                  cleanP &&
                  p.productName.trim().toLowerCase() === cleanP &&
                  p.status !== '✅ Đã giao đủ' &&
                  p.remainQty > 0
              )
              .sort(
                (a, b) =>
                  (a.dueDate || '9999-12-31').localeCompare(b.dueDate || '9999-12-31')
              )[0] ||
            ordersList
              .filter(
                (p) =>
                  cleanP &&
                  p.productName.trim().toLowerCase() === cleanP &&
                  p.status !== '✅ Đã giao đủ'
              )
              .sort(
                (a, b) =>
                  (a.dueDate || '9999-12-31').localeCompare(b.dueDate || '9999-12-31')
              )[0] ||
            ordersList.find((p) => cleanP && p.productName.trim().toLowerCase() === cleanP);

          if (firstOp) {
            applyOperationSelection(firstOp, matchingPo ? matchingPo.poId : 'PO-THEO-KH');
            // Guarantee selectedSpId remains the exact product the worker chose
            setSelectedSpId(spId);
          } else {
            setSelectedPoId(matchingPo ? matchingPo.poId : 'PO-THEO-KH');
          }
        },
      };
    }

    if (activePicker === 'OPERATION') {
      // Show current product ops at top, followed by all other ops so worker can also global-search!
      const curSp = selectedOp?.spId || selectedPo?.spId || selectedSpId;
      const sortedOps = [...operationsList].sort((a, b) => {
        const aMatch = a.spId === curSp ? 0 : 1;
        const bMatch = b.spId === curSp ? 0 : 1;
        if (aMatch !== bMatch) return aMatch - bMatch;
        return a.stepOrder - b.stepOrder;
      });
      const opts: PickerOptionItem[] = [
        {
          id: 'NC_STOP',
          primaryText: '🛑 Báo cáo Dừng Máy / Chờ Phôi Thuần Túy (Không ra SP)',
          secondaryText: 'Ghi nhận thời gian dừng máy khách quan hưởng 100% lương cơ bản',
          metaBadge: 'NC_STOP',
          metaVariant: 'amber',
        },
        ...sortedOps.map((op) => {
          const key = op.spId ? op.spId.trim().toUpperCase() : '';
          const aliasesList = key ? spAliasesMap.get(key) || [] : [];
          const aliasText = aliasesList.length > 0 ? ` [Bản vẽ PO: ${aliasesList[0]}]` : '';
          return {
            id: op.ncId,
            primaryText: `${op.opName} — ${op.productName}${aliasText}`,
            secondaryText: `KH: ${op.customer} · Máy: ${op.defaultMachine} · Dao: ${op.toolCode || '—'} · Vật liệu: ${op.matName || '—'}${aliasesList.length > 1 ? ` · Đơn: ${aliasesList.slice(1, 3).join(', ')}` : ''}`,
            category: op.customer,
            metaBadge: `${op.ncId} · Bước ${op.stepOrder}${op.isFinalOp === 1 ? ' [END]' : ' [WIP]'}`,
            metaVariant: (op.spId === curSp
              ? op.isFinalOp === 1
                ? 'emerald'
                : 'sky'
              : 'slate') as PickerOptionItem['metaVariant'],
            rightText: `${op.stdSeconds}s${op.isCriticalCheck === 1 ? ' ★' : ''}`,
            searchKeywords: `${op.ncId} ${op.spId} ${op.customer} ${op.productName} ${aliasesList.join(' ')} ${op.opName} ${op.defaultMachine}`,
          };
        }),
      ];
      return {
        title: 'Tìm & Chọn Nguyên Công Gia Công (627 NC)',
        subtitle: 'Ưu tiên nguyên công thuộc bản vẽ đang chọn lên đầu danh sách',
        options: opts,
        selectedId: selectedNcId,
        categoryChips: [
          { label: 'Tất cả NC', value: 'ALL', count: operationsList.length },
          ...customerStats.map((c) => ({ label: c.customer, value: c.customer })),
        ],
        categoryTitle: 'Lọc nguyên công theo Khách hàng:',
        activeCategory: selectedCustomerFilter,
        onCategoryChange: (cat: string) => setSelectedCustomerFilter(cat),
        onSelect: (ncId: string) => {
          hasUserModifiedSelectionRef.current = true;
          setCurrentSelectedPlanIndex(-1);
          if (ncId === 'NC_STOP') {
            setSelectedNcId('NC_STOP');
            setOkQty(0);
            setOpenStopSection(true);
            if (stopMinutes === 0) setStopMinutes(30);
            if (!isObjectiveStopReason(stopReason)) setStopReason('Chờ phôi / Chờ cẩu');
            setPendingRecordUid(generateIdempotentRecordUid('NC_STOP'));
            return;
          }
          const op = operationsList.find((o) => o.ncId === ncId);
          if (op) applyOperationSelection(op);
        },
      };
    }

    if (activePicker === 'MACHINE') {
      const opts: PickerOptionItem[] = machinesList.map((m) => ({
        id: m.name,
        primaryText: m.name,
        secondaryText: `Nhóm: ${m.group}${m.currentWorkerName ? ` · Đang đứng: ${m.currentWorkerName}` : ''}${m.currentPoId ? ` (${m.currentPoId})` : ''}`,
        metaBadge: m.id,
        metaVariant:
          m.status === 'RUNNING'
            ? 'emerald'
            : m.status === 'STOPPED'
              ? 'red'
              : m.status === 'SETUP'
                ? 'amber'
                : 'slate',
        rightText: m.status || 'IDLE',
        searchKeywords: `${m.id} ${m.name} ${m.group}`,
      }));
      return {
        title: 'Chọn Máy Gia Công Đang Đứng',
        subtitle: `Danh sách ${machinesList.length} máy công cụ tại xưởng`,
        options: opts,
        selectedId: machineName,
        onSelect: (name: string) => setMachineName(name),
      };
    }

    if (activePicker === 'TOOL') {
      const opts: PickerOptionItem[] = toolsList.map((t) => ({
        id: t.code,
        primaryText: `${t.name}`,
        secondaryText: `Nhóm: ${t.group} · Chuẩn ${t.edges} cạnh/mảnh · Tồn kho: ${t.stockQty ?? 0} mảnh`,
        metaBadge: t.code,
        metaVariant: (t.stockQty ?? 0) > 5 ? 'emerald' : 'amber',
        rightText: `Tồn: ${t.stockQty ?? 0}`,
        searchKeywords: `${t.code} ${t.group} ${t.name}`,
      }));
      return {
        title: 'Chọn Mã Dao Cụ / Mảnh Chíp Cắt',
        subtitle: `Danh mục ${toolsList.length} mã dao cụ tiêu chuẩn`,
        options: opts,
        selectedId: toolCode,
        onSelect: (code: string) => setToolCode(code),
      };
    }

    return null;
  }, [
    activePicker,
    ordersList,
    productsList,
    operationsList,
    machinesList,
    toolsList,
    selectedPoId,
    selectedProduct?.spId,
    selectedSpId,
    selectedOp?.spId,
    selectedPo?.spId,
    selectedNcId,
    machineName,
    toolCode,
    workDate,
    stopMinutes,
    stopReason,
    user?.workerId,
    selectedCustomerFilter,
    customerStats,
    handleSelectPo,
    applyOperationSelection,
    quickSwitch,
    openPinModal,
    toast,
  ]);

  // Handlers: Photo Upload, 1-for-1 Tool Swap, Outbox Sync, Submit Report
  const handlePhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCompressingPhoto(true);
    try {
      const dataUrl = await compressImageToDataUrl(file, 800, 0.65);
      setPhotoBase64(dataUrl);
      const sizeKb = Math.max(1, Math.round((dataUrl.length * 0.75) / 1024));
      toast.success(`Đã nén ảnh siêu nhẹ (${sizeKb} KB) chuẩn lưu Google Drive!`);
    } catch (err: any) {
      toast.error(err?.message || 'Không thể xử lý ảnh chụp.');
    } finally {
      setCompressingPhoto(false);
      e.target.value = '';
    }
  };

  const handleSaveManualCloudConfig = (inputStr: string) => {
    const trimmed = inputStr.trim();
    if (!trimmed) {
      toast.warning('Vui lòng dán link kết nối Cloud do Quản đốc chia sẻ.');
      return;
    }
    try {
      let sbUrl = '';
      let sbKey = '';
      if (trimmed.includes('sb_url=') && trimmed.includes('sb_key=')) {
        const u = new URL(trimmed.startsWith('http') ? trimmed : `https://dummy/${trimmed}`);
        sbUrl = u.searchParams.get('sb_url') || '';
        sbKey = u.searchParams.get('sb_key') || '';
      }

      if (sbUrl && sbKey) {
        saveStoredSupabaseConfig(sbUrl, sbKey);
        setCloudConnected(true);
        setCloudModalOpen(false);
        setCloudInputLink('');
        toast.success('🎉 Kết nối Supabase Cloud thành công! Báo cáo ca sẽ gửi về Quản đốc ngay lập tức.');
      } else {
        toast.warning('Link không chứa thông số kết nối hợp lệ. Bạn hãy bấm Quét mã QR từ màn hình Quản đốc.');
      }
    } catch {
      toast.error('Không thể nhận diện đường link kết nối.');
    }
  };

  const handleToolSwap = async () => {
    if (!toolCode) {
      toast.warning('Vui lòng chọn mã dao cụ trước khi đổi chíp.');
      return;
    }
    setSwappingTool(true);
    try {
      const res = await apiClient.post<{
        success: boolean;
        message: string;
        tool: { code: string; stockQty: number };
      }>('/master/tools/swap', {
        toolCode,
        machineName,
        oldInsertReturned,
        qtyIssued: 1,
        reason: swapReason,
      });
      toast.success(res.message);
      await loadBootstrapData(true);
    } catch (err: any) {
      toast.error(err?.message || 'Không thể ghi nhận đổi chíp 1-đổi-1.');
    } finally {
      setSwappingTool(false);
    }
  };

  const handleManualFlushOutbox = async () => {
    setSyncingOutbox(true);
    try {
      const res = await flushOfflineOutbox();
      if (res.synced > 0) {
        toast.success(`Đã đồng bộ thành công ${res.synced} phiếu chờ lên máy chủ!`);
        await loadBootstrapData(true);
      } else if (res.remaining > 0) {
        toast.warning(`Còn ${res.remaining} phiếu chưa gửi được — kiểm tra kết nối Wi-Fi xưởng.`);
      } else {
        toast.info('Tất cả phiếu đã được đồng bộ.');
      }
    } finally {
      setSyncingOutbox(false);
    }
  };

  const handleSubmitReport = async () => {
    if (!user) {
      openPinModal();
      return;
    }

    // Apply live stop timer minutes if worker left stopwatch running with stopMinutes === 0
    let finalStopMinutes = stopMinutes;
    if (finalStopMinutes === 0 && (stopTimer.isRunning || stopTimer.accumulatedMs > 0)) {
      finalStopMinutes = stopSnap.elapsedMinutes;
      setStopMinutes(finalStopMinutes);
    }

    if (okQty <= 0 && reworkQty <= 0 && scrapQty <= 0 && finalStopMinutes <= 0) {
      toast.warning('Vui lòng nhập sản lượng (OK / Sửa / Hủy) hoặc số phút Dừng máy!');
      return;
    }

    const effectiveNcId =
      selectedNcId === 'NC_STOP' || (!selectedOp && finalStopMinutes > 0)
        ? 'NC_STOP'
        : selectedNcId || 'NC_STOP';

    const effectiveWorkDate = workDate;
    const nowDt = new Date();
    const [wY, wM, wD] = effectiveWorkDate.slice(0, 10).split('-');
    const hh = String(nowDt.getHours()).padStart(2, '0');
    const mm = String(nowDt.getMinutes()).padStart(2, '0');
    const timeStr = (wD && wM) ? `${wD}/${wM} ${hh}:${mm}` : `${String(nowDt.getDate()).padStart(2, '0')}/${String(nowDt.getMonth() + 1).padStart(2, '0')} ${hh}:${mm}`;

    const payload: ReportSubmitPayload = {
      recordUid: pendingRecordUid,
      workDate: effectiveWorkDate,
      timeStr,
      shiftType,
      startTime,
      endTime,
      overtimeMinutes,
      isSunday: isSundaySelected,
      isLightsOut,
      workerId: user.workerId,
      machineName,
      machineMode,
      poId: selectedPoId || 'PO-THEO-KH',
      spId: selectedProduct?.spId || selectedOp?.spId || selectedPo?.spId || selectedSpId || undefined,
      customer: activeCustomerName || undefined,
      productName: activeProductName || undefined,
      opName: selectedOp?.opName || 'G/c hoàn thiện',
      ncId: effectiveNcId,
      toolCode,
      edgesUsed: toolEdgesState.edgesUsed,
      isEdgesDirty: toolEdgesState.isEdgesDirty,
      okQty,
      reworkQty,
      scrapQty,
      defectType: scrapQty > 0 ? defectType : '',
      damageValue: scrapQty > 0 ? damageValue : 0,
      stopMinutes: finalStopMinutes,
      stopReason: finalStopMinutes > 0 ? stopReason : 'Không có dừng máy',
      selfCheckOk,
      materialLot,
      handoverNote,
      photoBase64: photoBase64 || undefined,
    };

    setSubmittingReport(true);
    try {
      const result = await submitReportWithOfflineFallback(payload);
      if (result.queuedOffline) {
        toast.warning(
          `🟠 Mất kết nối mạng: Đã lưu an toàn phiếu (${payload.recordUid}) chờ tự động đồng bộ!`
        );
      } else if (result.response) {
        setTodayOverrideIncome(result.response.todayTotalIncome);
        toast.success(
          `✅ ${result.response.message} | Thu nhập ca: +${formatVnd(result.response.payroll.turnTotalIncome)}`
        );
        if (result.response.log) {
          saveClientStoredLog(result.response.log);
          const newSubmittedLog = result.response.log;
          // Optimistically update local state immediately so it shows with 0ms latency in "Lịch Sử Báo Cáo Của Tôi"
          setBootstrap((prev) => {
            if (!prev) return prev;
            const filtered = prev.recentLogs.filter(
              (l) => l.recordUid !== newSubmittedLog.recordUid && String(l.id) !== String(newSubmittedLog.id)
            );
            return {
              ...prev,
              recentLogs: [newSubmittedLog, ...filtered],
              todayAccumulated: {
                ...(prev.todayAccumulated || {}),
                [user.workerId]: (Number(prev.todayAccumulated?.[user.workerId] || 0) + Number(newSubmittedLog.income || 0)),
              },
            };
          });
        }
        if (result.response.warnings?.length) {
          toast.warning(result.response.warnings[0]);
        }
        await loadBootstrapData(true);
      }

      // Reset form turn counters & generate fresh idempotency UID for next submission
      hasUserModifiedQtyRef.current = false;
      setOkQty(0);
      setReworkQty(0);
      setScrapQty(0);
      setIsDamageDirty(false);
      setDamageValue(0);
      setStopMinutes(0);
      setStopTimer(resetPersistentStopTimer());
      setRunTimer(resetPersistentStopTimer());
      setPhotoBase64('');
      setHandoverNote('');
      setMachineMode('FIRST');
      setToolEdgesState(
        syncAutoToolEdges(
          { edgesUsed: 0, isEdgesDirty: false },
          0,
          selectedOp?.stdEdgesPerPcs ?? 0,
          true
        )
      );
      setPendingRecordUid(generateIdempotentRecordUid(effectiveNcId));
    } catch (err: any) {
      toast.error(err?.message || 'Gửi báo cáo thất bại.');
    } finally {
      setSubmittingReport(false);
    }
  };

  const handleDeleteLog = async (log: ProductionLogDto) => {
    const confirmText = `Bạn có chắc chắn muốn XÓA VĨNH VIỄN phiếu [${log.ncId} — ${log.opName}] (${log.okQty} OK)?\n\nPhiếu sẽ bị xóa hoàn toàn khỏi hệ thống (không lưu lại lịch sử) để bạn có thể báo cáo lại phiếu mới.`;
    if (!window.confirm(confirmText)) return;

    setDeletingLogId(log.id);
    try {
      let res: any = null;
      try {
        res = await apiClient.delete<{ success: boolean; message: string; todayTotalIncome: number }>(
          `/reports/${log.id}`
        );
      } catch (err) {
        console.warn('Backend API delete failed (static/offline), falling back to client/cloud void:', err);
      }

      // 1. Delete permanently from Supabase Cloud
      await deleteLogFromSupabase(log.id, log.recordUid);

      // 2. Delete permanently from local storage
      deleteFallbackLog(log.id);
      if (log.recordUid) deleteFallbackLog(log.recordUid);

      // 3. Completely remove from local state list
      const newIncome = Math.max(0, (todayOverrideIncome ?? myTodayIncome) - Number(log.income || 0));
      setBootstrap((prev) => {
        if (!prev) return prev;
        const filtered = prev.recentLogs.filter(
          (l) =>
            String(l.id) !== String(log.id) &&
            (!log.recordUid || l.recordUid !== log.recordUid) &&
            l.isVoided !== 1
        );
        return {
          ...prev,
          recentLogs: filtered,
          todayAccumulated: {
            ...(prev.todayAccumulated || {}),
            [user?.workerId || '']: newIncome,
          },
        };
      });

      setTodayOverrideIncome(newIncome);

      toast.success(`Đã xóa vĩnh viễn phiếu [${log.ncId}] thành công! Bạn có thể báo cáo lại cái mới.`);
      void loadBootstrapData(true);
    } catch (err: any) {
      toast.error(String(err?.message || 'Không thể xóa phiếu báo cáo. Vui lòng thử lại!'));
    } finally {
      setDeletingLogId(null);
    }
  };

  // Tab 2 Filtered Orders & Pending FAI Count
  const pendingFaiCount = useMemo(
    () =>
      ordersList.filter(
        (po) => po.remainQty > 0 && po.qtyPo >= 5 && po.faiStatus !== 'FAI_PASSED'
      ).length,
    [ordersList]
  );

  const filteredTab2Orders = useMemo(() => {
    return ordersList
      .filter((po) => {
        if (ordersFilter === 'PENDING_FAI') {
          return po.remainQty > 0 && po.qtyPo >= 5 && po.faiStatus !== 'FAI_PASSED';
        }
        return po.remainQty > 0 || po.finishedQty < po.qtyPo;
      })
      .filter((po) => {
        if (!ordersSearch.trim()) return true;
        return matchesSearch(
          `${po.poId} ${po.customer} ${po.productName} ${po.materialLot || ''}`,
          ordersSearch
        );
      });
  }, [ordersList, ordersFilter, ordersSearch]);

  // Tab 3 Personal / Factory Logs
  const isManagerOrLeader =
    user?.appRole === 'ADMIN' ||
    user?.appRole === 'DIRECTOR' ||
    user?.appRole === 'SHIFT_LEADER' ||
    user?.appRole === 'QC' ||
    user?.workerId === 'NV00053' ||
    user?.workerId === 'NV00266';
  const [logViewMode, setLogViewMode] = useState<'MY' | 'ALL'>('MY');

  const allFactoryLogs = useMemo(() => {
    const raw = bootstrap?.recentLogs && bootstrap.recentLogs.length > 0
      ? bootstrap.recentLogs
      : getAllFallbackLogs();
    return raw.filter((l) => l && l.isVoided !== 1);
  }, [bootstrap?.recentLogs]);

  const personalLogs = useMemo(() => {
    if (!user) return [];
    const cleanId = (user.workerId || '').trim().toLowerCase();
    const cleanName = removeVietnameseTones(user.name || '').toLowerCase().trim();
    return allFactoryLogs.filter((l) => {
      const lId = (l.workerId || '').trim().toLowerCase();
      const lName = removeVietnameseTones(l.workerName || '').toLowerCase().trim();
      if (cleanId && lId === cleanId) return true;
      if (cleanName && lName && (lName === cleanName || lName.includes(cleanName) || cleanName.includes(lName))) {
        return true;
      }
      return false;
    });
  }, [allFactoryLogs, user]);

  const effectiveLogViewMode: 'MY' | 'ALL' =
    logViewMode === 'ALL' || (personalLogs.length === 0 && isManagerOrLeader)
      ? 'ALL'
      : 'MY';

  const myRecentLogs = useMemo(() => {
    if (!user) return allFactoryLogs;
    return effectiveLogViewMode === 'ALL' ? allFactoryLogs : personalLogs;
  }, [allFactoryLogs, personalLogs, effectiveLogViewMode, user]);

  // Group logs by worker + workDate + shift + machine to calculate total mixed KPI for each machine and whole shift
  const { machineAggregatedKpiMap, shiftAggregatedKpiMap } = useMemo(() => {
    const mM = new Map<
      string,
      { totalEarnedSec: number; totalStopMin: number; logsCount: number; isSecondMach: boolean; sKey: string; mName: string }
    >();
    const sM = new Map<
      string,
      {
        mainEarnedSec: number;
        mainStopMin: number;
        mainMachinesCount: number;
        distinctMainMachines: Set<string>;
        anyMainOver100: boolean;
      }
    >();

    for (const l of myRecentLogs) {
      if (l.isVoided === 1) continue;
      const mName = (l.machineName || '').trim();
      const isSecond = l.machineMode === 'SECOND';
      const sKey = `${l.workerId || user?.workerId}_${l.workDate || 'today'}_${(l.shiftType || 'ca').slice(0, 4)}`;
      const mKey = `${sKey}_${mName}_${isSecond ? 'SECOND' : 'FIRST'}`;

      const ok = Number(l.okQty || 0);
      const rework = Number(l.reworkQty || 0);
      const scrap = Number(l.scrapQty || 0);
      const stopMin = Number(l.stopMinutes || 0);
      const stdSec = Number(l.stdSeconds || 1800);
      const totalMachined = ok + rework + scrap;
      const earnedSec = totalMachined * stdSec;

      if (!mM.has(mKey)) {
        mM.set(mKey, { totalEarnedSec: 0, totalStopMin: 0, logsCount: 0, isSecondMach: isSecond, sKey, mName });
      }
      const curM = mM.get(mKey)!;
      curM.totalEarnedSec += earnedSec;
      curM.totalStopMin += stopMin;
      curM.logsCount += 1;
      if (!isSecond) curM.isSecondMach = false;
    }

    for (const [, mVal] of mM.entries()) {
      if (mVal.isSecondMach) continue;
      if (!sM.has(mVal.sKey)) {
        sM.set(mVal.sKey, {
          mainEarnedSec: 0,
          mainStopMin: 0,
          mainMachinesCount: 0,
          distinctMainMachines: new Set(),
          anyMainOver100: false,
        });
      }
      const curS = sM.get(mVal.sKey)!;
      curS.mainEarnedSec += mVal.totalEarnedSec;
      curS.mainStopMin += mVal.totalStopMin;
      if (mVal.mName) curS.distinctMainMachines.add(mVal.mName);
      curS.mainMachinesCount = curS.distinctMainMachines.size;
      const mNetSec = Math.max(1, 28800 - mVal.totalStopMin * 60);
      const mKpi = (mVal.totalEarnedSec / mNetSec) * 100;
      if (mKpi >= 99.9) {
        curS.anyMainOver100 = true;
      }
    }

    return { machineAggregatedKpiMap: mM, shiftAggregatedKpiMap: sM };
  }, [myRecentLogs, user?.workerId]);

  return (
    <div className="w-full max-w-full overflow-x-clip pb-24">
      {/* ==================== STICKY LIVE SALARY & WORKER STATUS HEADER ==================== */}
      <header
        data-testid="worker-sticky-header"
        aria-label="Thu nhập tạm tính và trạng thái kết nối"
        className="sticky top-0 lg:top-[52px] z-30 border-b border-slate-200 bg-white/95 backdrop-blur shadow-sm"
      >
        <div className="mx-auto w-full max-w-3xl space-y-1.5 px-2.5 py-2 sm:px-4">
          {/* Compact 3-Column Strip: Turn Salary | Today Accumulated | Quick Actions */}
          <div className="grid grid-cols-[1fr_1fr_auto] items-stretch gap-2">
            <div className="min-w-0 rounded-xl border border-emerald-200 bg-emerald-50/90 px-2.5 py-1.5">
              <div className="flex items-center justify-between gap-1 text-[11px] font-bold text-emerald-800">
                <span className="truncate">Lượt này</span>
                {effectivePayroll.mealAllowance > 0 && (
                  <span className="shrink-0 font-mono-num text-[10px] font-extrabold text-amber-800">
                    +{Math.round(effectivePayroll.mealAllowance / 1000)}k ăn
                  </span>
                )}
              </div>
              <div
                data-testid="live-turn-income"
                className="font-mono-num tabular-nums truncate text-base font-black text-emerald-700 sm:text-lg"
              >
                {formatVnd(effectivePayroll.turnTotalIncome)}
              </div>
            </div>

            <div className="min-w-0 rounded-xl border border-blue-200 bg-blue-50/90 px-2.5 py-1.5">
              <div className="truncate text-[11px] font-bold text-blue-800">
                Tích lũy hôm nay
              </div>
              <div
                data-testid="today-accumulated-income"
                className="font-mono-num tabular-nums truncate text-base font-black text-blue-700 sm:text-lg"
              >
                {formatVnd(myTodayIncome)}
              </div>
            </div>

            <div className="flex flex-col justify-between gap-1">
              <button
                type="button"
                title="Đổi mã PIN / Mật khẩu cá nhân"
                aria-label="Đổi mã PIN / Mật khẩu cá nhân"
                onClick={openChangePinModal}
                className="flex h-7 w-9 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 shadow-sm transition-colors hover:border-blue-500 hover:bg-blue-50 hover:text-blue-700"
              >
                <KeyRound className="h-3.5 w-3.5 text-blue-600" />
              </button>

              <button
                type="button"
                title="Làm mới dữ liệu"
                aria-label="Làm mới dữ liệu"
                onClick={() => void loadBootstrapData(false)}
                disabled={loadingBootstrap}
                className="flex h-7 w-9 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 shadow-sm transition-colors hover:border-blue-500 hover:bg-slate-50 hover:text-blue-700 disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loadingBootstrap ? 'animate-spin text-blue-600' : 'text-slate-600'
                    }`}
                />
              </button>
            </div>
          </div>

          {/* Conditional Amber Sync Banner ONLY when offline or pending sync */}
          {(!isOnline || outboxItems.length > 0) && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900">
              <div className="flex min-w-0 items-center gap-1.5">
                <CloudOff className="h-4 w-4 shrink-0 text-amber-600" />
                <span className="truncate">
                  {!isOnline
                    ? `Đang ngoại tuyến — đã lưu tạm ${outboxItems.length} phiếu trên máy`
                    : `Đang chờ đồng bộ ${outboxItems.length} phiếu báo cáo`}
                </span>
              </div>
              {outboxItems.length > 0 && (
                <button
                  type="button"
                  disabled={syncingOutbox}
                  onClick={() => void handleManualFlushOutbox()}
                  className="shrink-0 rounded-lg border border-amber-400 bg-white px-2.5 py-1 text-[11px] font-extrabold text-amber-900 shadow-sm hover:bg-amber-100"
                >
                  {syncingOutbox ? 'Đang gửi...' : 'Đồng bộ ngay'}
                </button>
              )}
            </div>
          )}
        </div>
      </header>

      {/* ==================== MAIN CONTENT AREA ==================== */}
      <main className="mx-auto w-full max-w-3xl space-y-3 px-2.5 pt-3 sm:px-4">
        {/* Device Cloud Connection Status */}
        {isStaticHost() && !cloudConnected ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-bold text-amber-900 shadow-sm">
            <div className="flex min-w-0 items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
              <span className="truncate">
                Chưa kết nối Cloud: Báo cáo chỉ lưu trên máy này và Quản lý chưa nhận được.
              </span>
            </div>
            <button
              type="button"
              onClick={() => setCloudModalOpen(true)}
              className="shrink-0 rounded-lg bg-amber-600 px-3 py-1 text-xs font-black text-white shadow hover:bg-amber-700"
            >
              Kết Nối Cloud Ngay
            </button>
          </div>
        ) : cloudConnected ? (
          <div className="flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-1.5 text-[11px] font-bold text-emerald-800">
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
              Supabase Cloud: Đang kết nối trực tiếp — Báo cáo gửi về Quản đốc tức thì.
            </span>
            <button
              type="button"
              onClick={() => setCloudModalOpen(true)}
              className="text-[10px] text-emerald-700 underline hover:text-emerald-900"
            >
              Cấu hình
            </button>
          </div>
        ) : null}

        {/* ==================== TAB 1: ⚡ BÁO CÁO SẢN XUẤT ==================== */}
        {activeTab === 'REPORT' && (
          <>
            {/* 0. Banner Gợi ý Nhiệm vụ Kế hoạch Ngày */}
            {myPlanRows.length > 0 && (
              <div className="rounded-2xl border-2 border-blue-300 bg-gradient-to-r from-blue-50 via-indigo-50 to-blue-50 p-3 shadow-md">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2">
                    <span className="flex h-6 w-6 items-center justify-center rounded-full bg-blue-600 text-white font-black text-xs">
                      📋
                    </span>
                    <span className="text-xs font-black uppercase text-blue-900">
                      Kế Hoạch Phân Công Ngày ({myPlanRows.length} nhiệm vụ)
                    </span>
                  </div>
                  <span className="text-[11px] font-bold text-blue-700 bg-blue-100 border border-blue-200 px-2 py-0.5 rounded-full">
                    ⚡ Chạm thẻ để tự động điền form
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {myPlanRows.map((plan, pIdx) => {
                    const isCurrentSelected = currentSelectedPlanIndex === pIdx;

                    const qtyDisplay =
                      plan.plannedQty === 0.25
                        ? '0.25 ca (¼)'
                        : plan.plannedQty === 0.5
                          ? '0.5 ca (½)'
                          : plan.plannedQty === 0.75
                            ? '0.75 ca (¾)'
                            : plan.plannedQty === 0.33
                              ? '0.33 ca (⅓)'
                              : `${plan.plannedQty} SP`;

                    return (
                      <button
                        key={plan.id || pIdx}
                        type="button"
                        onClick={() => {
                          hasUserModifiedSelectionRef.current = false;
                          setCurrentSelectedPlanIndex(pIdx);
                          applyPlanRowSelection(plan, false);
                        }}
                        className={`flex flex-col text-left p-2.5 rounded-xl border-2 transition-all relative ${isCurrentSelected
                            ? 'border-blue-600 bg-blue-600 text-white shadow-md ring-2 ring-blue-300 scale-[1.01]'
                            : 'border-blue-200 bg-white text-slate-800 hover:border-blue-400 hover:bg-blue-50/70 shadow-xs'
                          }`}
                      >
                        <div className="flex items-center justify-between gap-1 text-xs font-black">
                          <span className="flex items-center gap-1.5 truncate">
                            <span>⚙️ {plan.machineName || 'Chưa gán máy'}</span>
                            {plan.note && /ghép 2 máy|\+0\.33/i.test(plan.note) && (
                              <span
                                className={`px-1.5 py-0.2 rounded text-[10px] font-black ${isCurrentSelected
                                    ? 'bg-amber-400 text-slate-950'
                                    : 'bg-amber-100 text-amber-900 border border-amber-300'
                                  }`}
                              >
                                ⭐ Ghép (+0.33)
                              </span>
                            )}
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            {isCurrentSelected && (
                              <span className="px-1.5 py-0.2 rounded bg-white text-blue-900 text-[10px] font-black">
                                ✓ ĐANG CHỌN
                              </span>
                            )}
                            <span
                              className={`px-2 py-0.5 rounded font-mono text-[11px] font-black ${isCurrentSelected
                                  ? 'bg-white/20 text-white'
                                  : 'bg-emerald-100 text-emerald-900 border border-emerald-300'
                                }`}
                            >
                              {qtyDisplay}
                            </span>
                          </div>
                        </div>
                        <div
                          className={`mt-1 text-xs truncate font-bold ${isCurrentSelected ? 'text-white' : 'text-blue-900'
                            }`}
                        >
                          {plan.customer ? `[${plan.customer}] ` : ''}
                          {plan.productName || 'Chi tiết theo bản vẽ'}
                        </div>
                        {plan.opName && (
                          <div
                            className={`text-[11px] truncate ${isCurrentSelected ? 'text-white/90 font-medium' : 'text-slate-600'
                              }`}
                          >
                            {plan.opName}
                          </div>
                        )}
                        {plan.note && (
                          <div
                            className={`mt-1 text-[10px] italic truncate ${isCurrentSelected ? 'text-white/80' : 'text-slate-500'
                              }`}
                          >
                            📝 {plan.note}
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>

                {/* Thẻ hiển thị công việc điều động đột xuất (khi quét mã hoặc chọn ngoài kế hoạch) */}
                {currentSelectedPlanIndex === -1 && (
                  <div className="mt-2.5 flex flex-col text-left p-2.5 rounded-xl border-2 border-amber-500 bg-gradient-to-r from-amber-500 to-amber-600 text-white shadow-md ring-2 ring-amber-300">
                    <div className="flex items-center justify-between gap-1 text-xs font-black">
                      <span className="flex items-center gap-1.5 truncate">
                        <span>🔄 HÀNG ĐIỀU ĐỘNG ĐỘT XUẤT</span>
                        <span className="px-1.5 py-0.2 rounded text-[10px] font-black bg-white/20 text-white">
                          {mobilizedTaskInfo?.source === 'QR' ? '📷 Quét mã vạch' : '⚡ Ngoài kế hoạch'}
                        </span>
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        <span className="px-1.5 py-0.2 rounded bg-white text-amber-900 text-[10px] font-black">
                          ✓ ĐANG CHỌN
                        </span>
                      </div>
                    </div>
                    <div className="mt-1 text-xs font-bold text-white truncate">
                      [{selectedPoId}] {selectedOp?.ncId || selectedNcId} — {activeProductName || 'Hàng gia công điều động'}
                    </div>
                    <div className="text-[11px] text-amber-100 flex items-center justify-between mt-1">
                      <span className="truncate mr-2">
                        {selectedOp?.opName || 'Gia công theo lệnh điều động'} · Máy: {machineName}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          if (myPlanRows.length > 0) {
                            hasUserModifiedSelectionRef.current = false;
                            setCurrentSelectedPlanIndex(0);
                            applyPlanRowSelection(myPlanRows[0], false);
                          }
                        }}
                        className="shrink-0 px-2 py-0.5 rounded bg-white text-amber-900 font-extrabold text-[10px] hover:bg-amber-100 transition-colors shadow-2xs"
                      >
                        ↩ Về kế hoạch ngày
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
            {/* 1. Hero QR Scan Button + Fast Search + 8-Step Guide + Quick Customer Filter */}
            <Card className="space-y-2.5 border-slate-200 bg-white p-3 sm:p-4">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setQrModalOpen(true)}
                  className="flex min-h-[52px] w-full min-w-0 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-3 py-2 text-sm font-black tracking-wide text-white shadow-md shadow-blue-600/20 transition-all hover:from-blue-700 hover:to-indigo-700 active:scale-[0.99]"
                >
                  <QrCode className="h-5 w-5 shrink-0" />
                  <span className="truncate">QUÉT MÃ QR PHIẾU</span>
                </button>

                <button
                  type="button"
                  onClick={() => setGuideModalOpen(true)}
                  className="flex min-h-[52px] w-full min-w-0 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-amber-500 to-orange-600 px-3 py-2 text-sm font-black tracking-wide text-white shadow-md shadow-orange-500/20 transition-all hover:from-amber-600 hover:to-orange-700 active:scale-[0.99]"
                >
                  <BookOpen className="h-5 w-5 shrink-0" />
                  <span className="truncate">📖 HƯỚNG DẪN 8 BƯỚC (VIDEO 10S)</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => {
                  setSelectedCustomerFilter('ALL');
                  setActivePicker('OPERATION');
                }}
                className="flex min-h-[46px] w-full min-w-0 items-center justify-between gap-2 rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 text-left text-xs font-medium text-slate-700 transition-colors hover:border-blue-400 hover:bg-blue-50/50 hover:text-slate-900"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Search className="h-4 w-4 shrink-0 text-blue-600" />
                  <span className="truncate">
                    Tìm nhanh không dấu: mã NC, tên bản vẽ (&quot;, Φ, #), khách hàng...
                  </span>
                </span>
                <span className="shrink-0 rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 font-mono-num text-[11px] font-bold text-blue-700">
                  {operationsList.length} NC
                </span>
              </button>

              {/* Quick Customer Dropdown Bar (Tap to unfold downwards, zero horizontal scrollbar!) */}
              <div className="rounded-xl border-2 border-blue-200/90 bg-blue-50/70 p-2.5 shadow-sm transition-all">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setIsCustomerDropdownOpen((prev) => !prev)}
                    className="flex min-h-[46px] flex-1 items-center justify-between gap-2 rounded-lg border border-blue-300 bg-white px-3 py-2 text-left shadow-xs transition-all hover:border-blue-400 hover:bg-blue-50/50 active:scale-[0.99]"
                    aria-expanded={isCustomerDropdownOpen}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white shadow-xs">
                        <Building2 className="h-4 w-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-[10px] font-black uppercase tracking-wider text-blue-700">
                          Khách hàng sản xuất (Chạm để mở menu chọn):
                        </div>
                        <div className="truncate text-xs sm:text-sm font-extrabold text-slate-900">
                          {selectedCustomerFilter === 'ALL' ? (
                            <span className="text-slate-800">Tất cả khách hàng ({productsList.length} SP)</span>
                          ) : (
                            <span className="text-blue-900">
                              🏢 {selectedCustomerFilter} (
                              {customerStats.find((c) => c.customer === selectedCustomerFilter)?.count ?? 0} SP)
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1 rounded-md bg-blue-50 px-2 py-1 text-xs font-bold text-blue-700 border border-blue-200/80">
                      <span>{isCustomerDropdownOpen ? 'Thu gọn' : 'Chọn KH'}</span>
                      <ChevronDown
                        className={`h-4 w-4 text-blue-600 transition-transform duration-200 ${isCustomerDropdownOpen ? 'rotate-180' : ''
                          }`}
                      />
                    </div>
                  </button>
                  {selectedCustomerFilter !== 'ALL' && (
                    <button
                      type="button"
                      onClick={() => setSelectedCustomerFilter('ALL')}
                      className="flex min-h-[46px] shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-bold text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                      title="Bỏ lọc khách hàng"
                    >
                      Bỏ lọc
                    </button>
                  )}
                </div>

                {/* Downward Unfolded Customer Grid ("Tự trải xuống", big finger-friendly touch targets) */}
                {isCustomerDropdownOpen && (
                  <div className="mt-2.5 space-y-2 border-t border-blue-200/80 pt-2.5 animate-in fade-in slide-in-from-top-1 duration-150">
                    <div className="flex items-center justify-between text-[11px] font-bold text-blue-900">
                      <span>Chọn khách hàng ({customerStats.length} đơn vị):</span>
                      <span className="text-slate-500 font-normal">Chạm để chọn &amp; nạp bản vẽ</span>
                    </div>
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 max-h-[320px] overflow-y-auto pr-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedCustomerFilter('ALL');
                          setIsCustomerDropdownOpen(false);
                          setActivePicker('PRODUCT');
                        }}
                        className={`flex min-h-[44px] items-center justify-between rounded-lg px-3 py-2 text-xs font-bold transition-all text-left ${selectedCustomerFilter === 'ALL'
                            ? 'bg-blue-600 text-white shadow-sm ring-2 ring-blue-300'
                            : 'border border-slate-200 bg-white text-slate-800 hover:border-blue-300 hover:bg-blue-50'
                          }`}
                      >
                        <span className="flex items-center gap-1.5">
                          <Building2 className="h-3.5 w-3.5" />
                          <span>Tất cả khách hàng</span>
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 font-mono-num text-[11px] ${selectedCustomerFilter === 'ALL'
                              ? 'bg-blue-800 text-white'
                              : 'bg-slate-100 text-slate-700'
                            }`}
                        >
                          {productsList.length} SP
                        </span>
                      </button>
                      {customerStats.map(({ customer, count }) => {
                        const isSelected = selectedCustomerFilter === customer;
                        return (
                          <button
                            key={customer}
                            type="button"
                            onClick={() => {
                              handleQuickCustomerSelect(customer);
                              setIsCustomerDropdownOpen(false);
                            }}
                            className={`flex min-h-[44px] items-center justify-between rounded-lg px-3 py-2 text-xs font-bold transition-all text-left ${isSelected
                                ? 'bg-blue-600 text-white shadow-sm ring-2 ring-blue-300'
                                : 'border border-blue-200 bg-white text-blue-950 hover:border-blue-400 hover:bg-blue-100/70'
                              }`}
                          >
                            <span className="flex items-center gap-1.5 truncate pr-2">
                              <span className="shrink-0 text-sm">🏢</span>
                              <span className="truncate">{customer}</span>
                            </span>
                            <span
                              className={`shrink-0 rounded-full px-2 py-0.5 font-mono-num text-[11px] font-black ${isSelected ? 'bg-blue-800 text-white' : 'bg-blue-100 text-blue-800'
                                }`}
                            >
                              {count} SP
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </Card>

            {/* 2. Shift Handover Yellow Alert Banner (Auto-triggers when machine or PO has handoverNote) */}
            {matchingHandoverAlerts.length > 0 && (
              <div
                role="alert"
                className="rounded-xl border-2 border-amber-300 bg-amber-50 p-3.5 text-amber-900 shadow-sm"
              >
                <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-amber-800">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                  <span>⚠️ Lưu Ý Bàn Giao Từ Ca Trước ({matchingHandoverAlerts[0].machineName})</span>
                </div>
                <p className="mt-1 break-words text-sm font-bold text-amber-950">
                  &ldquo;{matchingHandoverAlerts[0].handoverNote}&rdquo;
                </p>
                <div className="mt-1 text-[11px] text-amber-800">
                  Thợ bàn giao: <strong>{matchingHandoverAlerts[0].workerName}</strong> ·{' '}
                  {matchingHandoverAlerts[0].shiftType} · Lệnh {matchingHandoverAlerts[0].poId}
                </div>
              </div>
            )}

            {/* 3. Multi-Line Searchable Selection Cards (Zero <select> truncation!) */}
            <Card className="space-y-2.5 border-slate-200 bg-white p-3 sm:p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
                  1. Lệnh Sản Xuất · Bản Vẽ · Nguyên Công &amp; Máy
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedNcId('NC_STOP');
                    setOkQty(0);
                    setOpenStopSection(true);
                    if (stopMinutes === 0) setStopMinutes(30);
                    if (!isObjectiveStopReason(stopReason)) setStopReason('Chờ phôi / Chờ cẩu');
                  }}
                  className="min-h-[40px] rounded-xl border border-amber-300 bg-amber-50 px-3 text-xs font-bold text-amber-800 transition-colors hover:bg-amber-100"
                >
                  🛑 Chỉ báo dừng máy
                </button>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {/* PO Trigger */}
                <button
                  type="button"
                  onClick={() => setActivePicker('PO')}
                  className="flex min-h-[54px] w-full min-w-0 items-center justify-between gap-2 rounded-xl border border-slate-300 bg-slate-50 p-3 text-left text-slate-900 transition-colors hover:border-blue-400 hover:bg-blue-50/50"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-[11px] font-semibold uppercase text-slate-600">
                      Đơn hàng / Lệnh SX (PO)
                    </div>
                    <div className="mt-0.5 truncate font-mono-num text-sm font-extrabold text-blue-700">
                      {selectedPo
                        ? `${selectedPo.poId} (${selectedPo.customer})`
                        : selectedPoId === 'PO-THEO-KH'
                          ? `PO-THEO-KH (${selectedOp?.customer || selectedProduct?.customer || 'Vico - Nội bộ / Khách lẻ'})`
                          : selectedPoId || 'PO-THEO-KH'}
                    </div>
                  </div>
                  <ChevronRight className="h-5 w-5 shrink-0 text-slate-500" />
                </button>

                {/* Machine Trigger with 1-touch Preferred Chips */}
                <div className="flex flex-col gap-1.5 min-w-0">
                  <button
                    type="button"
                    onClick={() => setActivePicker('MACHINE')}
                    className="flex min-h-[54px] w-full min-w-0 items-center justify-between gap-2 rounded-xl border border-slate-300 bg-slate-50 p-3 text-left text-slate-900 transition-colors hover:border-blue-400 hover:bg-blue-50/50"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[11px] font-semibold uppercase text-slate-600 flex items-center gap-1.5">
                        <span>Máy gia công đứng vận hành</span>
                        {preferredMachines.length > 0 && (
                          <span className="rounded bg-emerald-100 px-1.5 py-0.2 text-[10px] font-black text-emerald-800">
                            ⭐ Ưu tiên SP
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 truncate text-sm font-extrabold text-emerald-700">
                        {machineName}
                      </div>
                    </div>
                    <ChevronRight className="h-5 w-5 shrink-0 text-slate-500" />
                  </button>

                  {/* 1-touch Quick Machine Switcher Chips */}
                  {preferredMachines.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50/70 p-1.5">
                      <span className="text-[10px] font-bold text-emerald-900 mr-0.5">Ưu tiên máy:</span>
                      {preferredMachines.map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setMachineName(m)}
                          className={`min-h-[26px] rounded-md px-2 text-[11px] font-bold transition-all shadow-2xs ${machineName === m
                              ? 'bg-emerald-600 text-white ring-2 ring-emerald-400'
                              : 'border border-emerald-300 bg-white text-emerald-800 hover:bg-emerald-100'
                            }`}
                          title={`Chạm chọn nhanh ${m}`}
                        >
                          {machineName === m ? '✓ ' : ''}{m}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Product Full Multi-line Trigger */}
              <button
                type="button"
                onClick={() => setActivePicker('PRODUCT')}
                className="flex min-h-[56px] w-full min-w-0 items-start justify-between gap-2 rounded-xl border border-slate-300 bg-slate-50 p-3 text-left text-slate-900 transition-colors hover:border-blue-400 hover:bg-blue-50/50"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold uppercase text-slate-600">
                    <span>Chi tiết bản vẽ / Khách hàng</span>
                    {activeCustomerName && (
                      <Badge variant="info">
                        {activeCustomerName}
                      </Badge>
                    )}
                  </div>
                  <div className="mt-1 break-words text-sm font-extrabold leading-snug text-slate-900">
                    {activeProductName || 'Chạm để chọn bản vẽ sản phẩm...'}
                  </div>
                </div>
                <ChevronRight className="mt-1 h-5 w-5 shrink-0 text-slate-500" />
              </button>

              {/* Operation Multi-line Trigger */}
              <button
                type="button"
                onClick={() => setActivePicker('OPERATION')}
                className="flex min-h-[56px] w-full min-w-0 items-start justify-between gap-2 rounded-xl border border-blue-300 bg-blue-50/50 p-3 text-left text-slate-900 transition-colors hover:border-blue-500 hover:bg-blue-50"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold text-blue-700">
                    <span className="font-mono-num font-extrabold">
                      {selectedOp ? selectedOp.ncId : 'NC_STOP'}
                    </span>
                    {selectedOp && (
                      <Badge variant={selectedOp.isFinalOp === 1 ? 'success' : 'info'}>
                        {selectedOp.isFinalOp === 1
                          ? `Bước ${selectedOp.stepOrder} (End - Nhập kho)`
                          : `Bước ${selectedOp.stepOrder} (Bán TP WIP)`}
                      </Badge>
                    )}
                  </div>
                  <div className="mt-1 break-words text-sm font-extrabold leading-snug text-slate-900">
                    {selectedOp
                      ? `${selectedOp.opName} (ĐM: ${formatDurationSec(selectedOp.stdSeconds)})`
                      : '🛑 Báo cáo Dừng Máy / Chờ Phôi (Hưởng 100% Lương CB)'}
                  </div>
                </div>
                <ChevronRight className="mt-1 h-5 w-5 shrink-0 text-blue-600" />
              </button>

              {/* Dual Machine Mode Selector (100% vs 0.33) */}
              <div className="grid grid-cols-2 gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setMachineMode('FIRST');
                    if (primaryPlanRow && primaryPlanRow.machineName && machineName !== primaryPlanRow.machineName) {
                      setMachineName(primaryPlanRow.machineName);
                    }
                  }}
                  className={`flex min-h-[48px] min-w-0 items-center justify-center gap-1.5 rounded-xl border px-2.5 text-xs font-extrabold transition-colors ${machineMode === 'FIRST'
                      ? 'border-emerald-400 bg-emerald-50 text-emerald-800 shadow-sm'
                      : 'border-slate-300 bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                >
                  <Cpu className="h-4 w-4 shrink-0" />
                  <span className="truncate">Máy chính (100%)</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMachineMode('SECOND');
                    if (secondaryPlanRow && secondaryPlanRow.machineName && machineName !== secondaryPlanRow.machineName) {
                      setMachineName(secondaryPlanRow.machineName);
                    }
                  }}
                  className={`flex min-h-[48px] min-w-0 items-center justify-center gap-1.5 rounded-xl border px-2.5 text-xs font-extrabold transition-colors ${machineMode === 'SECOND' || effectivePayroll.effectiveMachineMode === 'SECOND'
                      ? 'border-violet-400 bg-violet-50 text-violet-800 shadow-sm'
                      : 'border-slate-300 bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                >
                  <Layers className="h-4 w-4 shrink-0" />
                  <span className="truncate">Ghép máy 2 (0.33)</span>
                </button>
              </div>

              {/* Tích hợp thông tin Máy phụ khi Ghép máy 2 */}
              {machineMode === 'SECOND' && (
                <div className="rounded-xl border border-violet-300 bg-violet-50/90 p-2.5 space-y-2">
                  <div className="flex items-center justify-between text-xs font-black text-violet-950">
                    <span className="flex items-center gap-1.5">
                      <Layers className="h-4 w-4 text-violet-600" />
                      <span>ĐANG VẬN HÀNH MÁY PHỤ (+0.33 HỆ SỐ LƯƠNG KHOÁN)</span>
                    </span>
                    <span className="bg-violet-200 text-violet-900 text-[10px] px-2 py-0.5 rounded-full font-black border border-violet-300">
                      +33% Lương
                    </span>
                  </div>
                  <div className="text-xs text-violet-900">
                    Máy phụ ghi nhận: <strong className="text-violet-950 font-black text-sm">{machineName}</strong>
                    {secondaryPlanRow && (
                      <span className="ml-2 font-bold text-violet-700">
                        (Chi tiết: {secondaryPlanRow.productName || secondaryPlanRow.opName})
                      </span>
                    )}
                  </div>
                  {primaryPlanRow && secondaryPlanRow && primaryPlanRow.machineName !== secondaryPlanRow.machineName && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-violet-200/80">
                      <span className="text-[11px] font-bold text-slate-600">Đổi nhanh máy:</span>
                      <button
                        type="button"
                        onClick={() => {
                          setMachineName(primaryPlanRow.machineName);
                          setMachineMode('FIRST');
                        }}
                        className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all ${machineName === primaryPlanRow.machineName
                            ? 'bg-emerald-600 text-white shadow-xs'
                            : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                          }`}
                      >
                        ⚙️ Máy chính: {primaryPlanRow.machineName}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setMachineName(secondaryPlanRow.machineName);
                          setMachineMode('SECOND');
                        }}
                        className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all ${machineName === secondaryPlanRow.machineName
                            ? 'bg-violet-600 text-white shadow-xs'
                            : 'bg-white border border-violet-300 text-violet-800 hover:bg-violet-100'
                          }`}
                      >
                        ⭐ Máy phụ: {secondaryPlanRow.machineName} (+0.33)
                      </button>
                    </div>
                  )}
                </div>
              )}
            </Card>

            {/* 4. Tech Spec Card + Tool Crib Lookup + Self-Check ★ */}
            {selectedOp && (
              <Card className="space-y-3 border-slate-200 bg-white p-3 sm:p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-blue-700">
                    <Sparkles className="h-4 w-4 shrink-0 text-blue-600" />
                    <span>Hướng Dẫn Công Nghệ &amp; Tự Kiểm</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {selectedPo && (
                      <span className="font-mono-num text-xs font-bold text-slate-700">
                        Tiến độ PO: <strong className="text-emerald-700">{selectedPo.finishedQty}</strong> /{' '}
                        {selectedPo.qtyPo} SP (NC đã làm: {opDoneSoFar})
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => setActivePicker('TOOL')}
                      className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1 text-xs font-bold text-slate-700 shadow-sm transition-colors hover:border-blue-400 hover:bg-blue-50 hover:text-blue-700"
                    >
                      <Wrench className="h-3.5 w-3.5 text-blue-600" />
                      <span>🔧 Tra Cứu Tủ Dao</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                    <div className="text-[11px] font-medium text-slate-600">Phôi / Vật liệu</div>
                    <div className="mt-0.5 break-words font-semibold text-slate-900">
                      {selectedOp.matName || 'Thép chế tạo máy'}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                    <div className="text-[11px] font-medium text-slate-600">Chế độ cắt chuẩn (Vc / f)</div>
                    <div className="font-mono-num mt-0.5 break-words font-semibold text-amber-800">
                      {selectedOp.cuttingRec || 'Theo phiếu công nghệ xưởng'}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                    <div className="text-[11px] font-medium text-slate-600">Dao cụ định mức</div>
                    <div className="mt-0.5 break-words font-semibold text-blue-700">
                      {selectedOp.toolCode ? `${selectedOp.toolCode} — ${selectedOp.toolName}` : 'Dao tiêu chuẩn'}
                    </div>
                  </div>
                </div>

                {/* Drawing & Tech Doc Buttons (Tích hợp Google Drive chống sai lỗi) */}
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => setDrawingModalOpen(true)}
                    className="flex-1 min-h-[44px] flex items-center justify-center gap-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold shadow-sm"
                  >
                    <FileText className="h-4 w-4" />
                    📐 Xem Bản Vẽ Kỹ Thuật (Google Drive)
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setDrawingModalOpen(true)}
                    className="min-h-[44px] flex items-center justify-center gap-1.5 border-slate-300 bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold"
                  >
                    <FolderOpen className="h-4 w-4 text-amber-600" />
                    Thư Mục Xưởng
                  </Button>
                </div>

                {/* Soft Warnings */}
                {combinedWarnings.length > 0 && (
                  <div className="space-y-1 rounded-xl border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900">
                    {combinedWarnings.map((w, idx) => (
                      <div key={idx} className="flex items-start gap-2">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                        <span>{w}</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Large Touch Self-Check ★ Toggle */}
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={selfCheckOk}
                  onClick={() => setSelfCheckOk((v) => !v)}
                  className={`flex min-h-[52px] w-full min-w-0 items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-all ${selfCheckOk
                      ? 'border-emerald-300 bg-emerald-50/80 text-emerald-900'
                      : 'border-amber-300 bg-amber-50 text-amber-900'
                    }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Star
                      className={`h-5 w-5 shrink-0 ${selfCheckOk ? 'fill-amber-500 text-amber-500' : 'text-amber-600'
                        }`}
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-extrabold sm:text-sm">
                        ★ Đã tự kiểm kích thước quan trọng (Self-Check)
                      </div>
                      <div className="text-[11px] text-slate-600">
                        {selectedOp.isCriticalCheck === 1
                          ? 'Nguyên công bắt buộc đo kiểm thước cặp / panme trước khi tháo phôi'
                          : 'Xác nhận bề mặt & kích thước đạt yêu cầu bản vẽ'}
                      </div>
                    </div>
                  </div>
                  <div
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border font-bold ${selfCheckOk
                        ? 'border-emerald-600 bg-emerald-600 text-white'
                        : 'border-amber-400 bg-white text-transparent'
                      }`}
                  >
                    ✓
                  </div>
                </button>
              </Card>
            )}

            {/* 5. Live Shift Run Timer Strip + 3 Quantity Steppers (Zero Overflow at 360px!) */}
            <Card className="space-y-3 border-slate-200 bg-white p-3 sm:p-4">
              {/* Optional Live Run Stopwatch vs End-of-Shift Quick Mode */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 p-2.5">
                <div className="min-w-0">
                  <div className="text-[11px] font-bold uppercase text-slate-600">
                    Chế độ bấm giờ chạy máy trực tiếp
                  </div>
                  <div className="font-mono-num text-sm font-extrabold text-blue-700">
                    {runTimer.isRunning || runSnap.elapsedSeconds > 0
                      ? `⏱️ Đang chạy: ${runSnap.formattedClock} (Từ ${startTime})`
                      : `Ca mặc định: ${startTime} → ${endTime}`}
                  </div>
                </div>
                {!runTimer.isRunning ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (runSnap.elapsedSeconds === 0) {
                        setStartTime(getNowVietnamHhMm());
                      }
                      setRunTimer((prev) => startPersistentStopTimer(prev, Date.now()));
                      toast.info('▶️ Đã bắt đầu bấm giờ ca chạy máy!');
                    }}
                    className="inline-flex min-h-[48px] items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 text-xs font-extrabold text-emerald-800 shadow-sm transition-colors hover:bg-emerald-100"
                  >
                    <Play className="h-4 w-4 fill-current text-emerald-600" />
                    <span>▶️ Bắt đầu ca</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      const nowStr = getNowVietnamHhMm();
                      setEndTime(nowStr);
                      setRunTimer((prev) => pausePersistentStopTimer(prev, Date.now()));
                      toast.success(`⏹️ Đã chốt giờ kết thúc: ${nowStr}`);
                    }}
                    className="inline-flex min-h-[48px] items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 text-xs font-extrabold text-amber-800 shadow-sm transition-colors hover:bg-amber-100"
                  >
                    <Pause className="h-4 w-4 text-amber-600" />
                    <span>⏹️ Chốt giờ</span>
                  </button>
                )}
              </div>

              {/* OK Quantity Row with Multi-Shift Fraction Support (0.25 ca, 0.5 ca, 0.75 ca, 1.0 NC) */}
              <div className="rounded-xl border-2 border-emerald-300 bg-emerald-50/70 p-3 shadow-xs">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5">
                  <div>
                    <span className="text-xs font-black uppercase tracking-wider text-emerald-900 flex items-center gap-1.5">
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                      <span>Sản Lượng ĐẠT Chuẩn (OK)</span>
                    </span>
                    <p className="text-[11px] text-emerald-700">
                      Hỗ trợ chia nhỏ theo ca (0.25, 0.5, 0.75...) hoặc số lượng nguyên
                    </p>
                  </div>

                  {/* Quick Fraction Shortcuts for Machining Shifts */}
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-[10px] font-bold text-slate-500 mr-0.5">Đặt nhanh:</span>
                    {[
                      { label: '0.25 ca (¼)', val: 0.25 },
                      { label: '0.5 ca (½)', val: 0.5 },
                      { label: '0.75 ca (¾)', val: 0.75 },
                      { label: '1.0 (Xong)', val: 1.0 },
                    ].map((preset) => (
                      <button
                        key={preset.val}
                        type="button"
                        onClick={() => {
                          hasUserModifiedQtyRef.current = true;
                          setOkQty(preset.val);
                        }}
                        className={`min-h-[30px] rounded-lg px-2 text-[11px] font-mono-num font-bold transition-all shadow-xs ${okQty === preset.val
                            ? 'bg-emerald-600 text-white ring-2 ring-emerald-400'
                            : 'border border-emerald-300 bg-white text-emerald-800 hover:bg-emerald-100'
                          }`}
                        title={`Đặt sản lượng ca này = ${preset.val}`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Large Touch Stepper: [-] [ Input ] [+] and Quick +0.25, +0.5, +1, +5 */}
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      aria-label="Giảm SL Đạt"
                      onClick={() => {
                        hasUserModifiedQtyRef.current = true;
                        setOkQty((q) => Math.max(0, Number((q <= 1 ? q - 0.25 : q - 1).toFixed(2))));
                      }}
                      className="flex h-[52px] w-[56px] shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-800 shadow-sm transition-all hover:bg-slate-50 active:scale-95"
                    >
                      <Minus className="h-6 w-6" />
                    </button>

                    <div className="relative flex-1">
                      <input
                        type="number"
                        step="any"
                        inputMode="decimal"
                        min={0}
                        aria-label="Số lượng Đạt OK"
                        value={okQty === 0 ? '' : okQty}
                        placeholder="0"
                        onWheel={(e) => (e.currentTarget as HTMLInputElement).blur()}
                        onChange={(e) => {
                          hasUserModifiedQtyRef.current = true;
                          const raw = e.target.value;
                          if (raw === '') {
                            setOkQty(0);
                            return;
                          }
                          const parsed = parseFloat(raw);
                          setOkQty(Number.isNaN(parsed) ? 0 : Math.max(0, parsed));
                        }}
                        className="font-mono-num tabular-nums h-[52px] w-full min-w-0 rounded-xl border border-emerald-300 bg-white px-2 text-center text-2xl font-black text-emerald-700 shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/15"
                      />
                      {okQty > 0 && okQty < 1 && (
                        <span className="absolute right-2.5 top-1/2 -translate-y-1/2 font-mono-num text-[11px] font-bold text-emerald-600 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200">
                          {Math.round(okQty * 100)}% NC
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      aria-label="Tăng SL Đạt"
                      onClick={() => {
                        hasUserModifiedQtyRef.current = true;
                        setOkQty((q) => Number((q < 1 ? q + 0.25 : q + 1).toFixed(2)));
                      }}
                      className="flex h-[52px] w-[56px] shrink-0 items-center justify-center rounded-xl border border-emerald-600 bg-emerald-600 text-white shadow-sm transition-all hover:bg-emerald-700 active:scale-95"
                    >
                      <Plus className="h-6 w-6 stroke-[3]" />
                    </button>
                  </div>

                  {/* Increment Pill Shortcuts */}
                  <div className="flex flex-wrap items-center justify-end gap-1 pt-0.5">
                    <span className="text-[10px] text-slate-500 font-bold mr-1">Cộng thêm:</span>
                    {[
                      { label: '+0.25', add: 0.25 },
                      { label: '+0.5', add: 0.5 },
                      { label: '+1', add: 1 },
                      { label: '+5', add: 5 },
                    ].map((item) => (
                      <button
                        key={item.label}
                        type="button"
                        onClick={() => {
                          hasUserModifiedQtyRef.current = true;
                          setOkQty((q) => Number((q + item.add).toFixed(2)));
                        }}
                        className="min-h-[28px] rounded-lg border border-emerald-200 bg-white px-2 font-mono-num text-xs font-bold text-emerald-700 shadow-2xs hover:bg-emerald-100/80 active:scale-95"
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* ==================== CƠ CHẾ CÂN ĐO TIẾN ĐỘ NGUYÊN CÔNG (CỘNG DỒN NHIỀU CA & NHIỀU NGƯỜI) ==================== */}
                <div className="mt-3 rounded-xl border border-blue-200 bg-white p-3 shadow-xs">
                  <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
                    <span className="font-extrabold text-blue-900 flex items-center gap-1.5">
                      <Layers className="h-4 w-4 text-blue-600 shrink-0" />
                      <span>Cân đo tiến độ NC: <strong>{selectedOp?.opName || 'Gia công'}</strong></span>
                    </span>
                    <span className="font-mono-num font-black text-blue-800">
                      Đã làm trước ca: <span className="text-blue-600">{Number(accumulatedOpOk.toFixed(2))}</span> / {targetOpQty} NC
                    </span>
                  </div>

                  {/* Two-Tone Progress Bar */}
                  <div className="mt-2 h-4 w-full rounded-full bg-slate-100 border border-slate-200 overflow-hidden relative shadow-inner">
                    {/* Previously done by other workers / prior shifts */}
                    <div
                      className="h-full bg-blue-600 transition-all duration-300"
                      style={{ width: `${Math.min(100, (accumulatedOpOk / targetOpQty) * 100)}%` }}
                      title={`Đã hoàn thành trước ca: ${Number(accumulatedOpOk.toFixed(2))} SP`}
                    />
                    {/* Contribution of this shift */}
                    {okQty > 0 && (
                      <div
                        className="h-full bg-emerald-500 opacity-90 absolute top-0 transition-all duration-300 animate-pulse"
                        style={{
                          left: `${Math.min(100, (accumulatedOpOk / targetOpQty) * 100)}%`,
                          width: `${Math.min(
                            100 - (accumulatedOpOk / targetOpQty) * 100,
                            (okQty / targetOpQty) * 100
                          )}%`,
                        }}
                        title={`Ca này bạn làm thêm: +${okQty} SP`}
                      />
                    )}
                  </div>

                  {/* Breakdown Summary After This Shift */}
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-[11px] font-semibold text-slate-700">
                    <div>
                      Sau ca này: <span className="font-mono-num font-black text-emerald-700">+{okQty}</span>
                      {' ➔ '}
                      Tổng đạt:{' '}
                      <strong className="font-mono-num text-sm text-blue-950">
                        {Number((accumulatedOpOk + okQty).toFixed(2))}
                      </strong>
                      {' / '}
                      {targetOpQty} NC ({Math.min(100, Math.round(((accumulatedOpOk + okQty) / targetOpQty) * 100))}%)
                    </div>
                    <div>
                      {accumulatedOpOk + okQty >= targetOpQty ? (
                        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2 py-0.5 text-[10px] font-black text-white shadow-2xs">
                          <CheckCircle2 className="h-3 w-3" />
                          <span>🎉 ĐỦ TIẾN ĐỘ HOÀN THÀNH</span>
                        </span>
                      ) : (
                        <span className="text-amber-800 font-bold bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                          ⏳ Còn thiếu {Number(Math.max(0, targetOpQty - (accumulatedOpOk + okQty)).toFixed(2))} NC
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Contributor List (Who did what so far) */}
                  {currentOpLogs.length > 0 && (
                    <div className="mt-2.5 border-t border-slate-100 pt-2 text-[11px]">
                      <div className="text-[10px] font-bold uppercase text-slate-500 mb-1">
                        Các ca &amp; anh em đã cùng gia công nguyên công này:
                      </div>
                      <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                        {currentOpLogs.map((l, idx) => (
                          <div
                            key={l.id || idx}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px]"
                          >
                            <span className="font-bold text-slate-800">{l.workerName}</span>
                            <span className="text-slate-500 text-[10px]">
                              ({l.shiftType ? l.shiftType.split(' ')[0] : 'Ca'} - {l.workDate?.slice(5)})
                            </span>
                            <span className="font-mono-num font-black text-emerald-700">
                              +{Number(l.okQty)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* REWORK & SCRAP Stacked Rows (Guaranteed zero horizontal overflow at 360px) */}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="min-w-0 rounded-xl border border-amber-200 bg-amber-50/60 p-2.5">
                  <div className="mb-1.5 text-xs font-extrabold uppercase text-amber-800">
                    🔧 Hàng Sửa Lại (Rework)
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      aria-label="Giảm SL Sửa lại"
                      onClick={() => setReworkQty((q) => Math.max(0, q - 1))}
                      className="flex h-[48px] w-[48px] shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-800 shadow-sm hover:bg-slate-50"
                    >
                      <Minus className="h-5 w-5" />
                    </button>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={0}
                      aria-label="Số lượng Sửa lại"
                      value={reworkQty}
                      onChange={(e) =>
                        setReworkQty(Math.max(0, Math.round(Number(e.target.value) || 0)))
                      }
                      className="font-mono-num tabular-nums h-[48px] w-full min-w-0 rounded-xl border border-amber-300 bg-white px-2 text-center text-xl font-extrabold text-amber-800 shadow-sm focus:border-amber-600 focus:outline-none focus:ring-2 focus:ring-amber-600/15"
                    />
                    <button
                      type="button"
                      aria-label="Tăng SL Sửa lại"
                      onClick={() => setReworkQty((q) => q + 1)}
                      className="flex h-[48px] w-[48px] shrink-0 items-center justify-center rounded-xl border border-amber-400 bg-amber-100 text-amber-900 shadow-sm hover:bg-amber-200"
                    >
                      <Plus className="h-5 w-5" />
                    </button>
                  </div>
                </div>

                <div className="min-w-0 rounded-xl border border-rose-200 bg-rose-50/60 p-2.5">
                  <div className="mb-1.5 text-xs font-extrabold uppercase text-rose-800">
                    🚨 Hàng Hủy / Phế Phẩm (NG)
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      aria-label="Giảm SL Hàng hủy"
                      onClick={() => setScrapQty((q) => Math.max(0, q - 1))}
                      className="flex h-[48px] w-[48px] shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-800 shadow-sm hover:bg-slate-50"
                    >
                      <Minus className="h-5 w-5" />
                    </button>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={0}
                      aria-label="Số lượng Hàng hủy NG"
                      value={scrapQty}
                      onChange={(e) =>
                        setScrapQty(Math.max(0, Math.round(Number(e.target.value) || 0)))
                      }
                      className="font-mono-num tabular-nums h-[48px] w-full min-w-0 rounded-xl border border-rose-300 bg-white px-2 text-center text-xl font-extrabold text-rose-700 shadow-sm focus:border-rose-600 focus:outline-none focus:ring-2 focus:ring-rose-600/15"
                    />
                    <button
                      type="button"
                      aria-label="Tăng SL Hàng hủy"
                      onClick={() => setScrapQty((q) => q + 1)}
                      className="flex h-[48px] w-[48px] shrink-0 items-center justify-center rounded-xl border border-rose-400 bg-rose-100 text-rose-900 shadow-sm hover:bg-rose-200"
                    >
                      <Plus className="h-5 w-5" />
                    </button>
                  </div>
                </div>
              </div>

              {/* Auto-Expanding NG Scrap Classification Panel */}
              {scrapQty > 0 && (
                <div className="space-y-2.5 rounded-xl border-2 border-rose-300 bg-rose-50/70 p-3">
                  <div className="text-xs font-extrabold uppercase tracking-wider text-rose-800">
                    ⚠️ Phân Loại Nguyên Nhân Hàng Hủy ({scrapQty} SP NG)
                  </div>

                  <div className="grid grid-cols-1 gap-2">
                    <button
                      type="button"
                      onClick={() => setDefectType('Lỗi Phôi Đúc / Nguyên liệu')}
                      className={`min-h-[50px] w-full rounded-xl border p-2.5 text-left text-xs transition-colors ${defectType.includes('Phôi')
                          ? 'border-emerald-400 bg-emerald-50 text-emerald-900 shadow-sm'
                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                    >
                      <div className="font-extrabold">
                        🪨 Lỗi Phôi Đúc / Rỗ Khí Nguyên Liệu (Khách quan)
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-600">
                        Được hỗ trợ 50% giờ công định mức, KHÔNG trừ phạt lương thợ
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setDefectType('Lỗi Chủ quan Cơ khí')}
                      className={`min-h-[50px] w-full rounded-xl border p-2.5 text-left text-xs transition-colors ${!defectType.includes('Phôi')
                          ? 'border-rose-400 bg-rose-100/70 text-rose-900 shadow-sm'
                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                    >
                      <div className="font-extrabold">
                        ⚠️ Lỗi Chủ Quan Gia Công Cơ Khí (Hụt dung sai / Gãy dao)
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-600">
                        Tính khấu trừ lũy tiến bậc thang (50% / 40% / 30%) &amp; chuyển Chờ QC duyệt
                      </div>
                    </button>
                  </div>

                  {!defectType.includes('Phôi') && (
                    <div className="space-y-1">
                      <label className="flex items-center justify-between text-xs font-bold text-rose-800">
                        <span>Giá trị thiệt hại ước tính (VNĐ)</span>
                        <span className="font-mono-num text-rose-700">
                          Phạt dự kiến: -{formatVnd(effectivePayroll.scrapPenalty)}
                        </span>
                      </label>
                      <input
                        type="number"
                        min={0}
                        step="any"
                        value={damageValue}
                        onChange={(e) => {
                          setIsDamageDirty(true);
                          setDamageValue(Math.max(0, Number(e.target.value) || 0));
                        }}
                        className="font-mono-num min-h-[48px] w-full min-w-0 rounded-xl border border-rose-300 bg-white px-3 text-sm font-bold text-rose-800 shadow-sm focus:border-rose-600 focus:outline-none focus:ring-2 focus:ring-rose-600/15"
                      />
                    </div>
                  )}
                </div>
              )}
            </Card>

            {/* 6. FOUR PROGRESSIVE DISCLOSURE ACCORDIONS */}
            <div className="space-y-2">
              {/* Accordion 1: Stop Timer & Machine Incident */}
              <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card">
                <button
                  type="button"
                  onClick={() => setOpenStopSection((v) => !v)}
                  className="flex min-h-[52px] w-full min-w-0 items-center justify-between gap-2 px-3.5 py-2.5 text-left transition-colors hover:bg-slate-50"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <Timer className="h-5 w-5 shrink-0 text-amber-600" />
                    <span className="truncate text-sm font-bold text-slate-900">
                      ⏱️ Dừng máy / Sự cố
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {(stopMinutes > 0 || stopTimer.isRunning || stopSnap.elapsedSeconds > 0) && (
                      <Badge variant="warning" className="font-mono-num">
                        {stopTimer.isRunning ? `Đang bấm ${stopSnap.formattedClock}` : `${stopMinutes}p`}
                      </Badge>
                    )}
                    <ChevronDown
                      className={`h-4 w-4 text-slate-500 transition-transform ${openStopSection ? 'rotate-180' : ''}`}
                    />
                  </div>
                </button>

                {openStopSection && (
                  <div className="space-y-3 border-t border-slate-200 bg-slate-50/70 p-3.5">
                    {/* Persistent Date.now() Stopwatch */}
                    <div className="rounded-xl border border-amber-300 bg-amber-50/70 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-[11px] font-semibold text-slate-600">
                            Đồng hồ dừng máy bền vững (tắt màn hình không mất giờ)
                          </div>
                          <div
                            data-testid="persistent-stop-clock"
                            className="font-mono-num tabular-nums mt-0.5 text-2xl font-black text-amber-800"
                          >
                            {stopSnap.formattedClock}
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {!stopTimer.isRunning ? (
                            <Button
                              type="button"
                              variant="warning"
                              size="lg"
                              onClick={() =>
                                setStopTimer((prev) => startPersistentStopTimer(prev, Date.now()))
                              }
                            >
                              <Play className="h-4 w-4 fill-current" /> Bấm giờ
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              variant="secondary"
                              size="lg"
                              onClick={() => {
                                const next = pausePersistentStopTimer(stopTimer, Date.now());
                                setStopTimer(next);
                                setStopMinutes(computeStopTimerElapsed(next, Date.now()).elapsedMinutes);
                              }}
                            >
                              <Pause className="h-4 w-4" /> Tạm dừng
                            </Button>
                          )}

                          {stopSnap.elapsedSeconds > 0 && (
                            <Button
                              type="button"
                              variant="success"
                              size="lg"
                              onClick={() => {
                                setStopMinutes(stopSnap.elapsedMinutes);
                                if (!isObjectiveStopReason(stopReason)) {
                                  setStopReason('Chờ phôi / Chờ cẩu');
                                }
                                toast.success(`Đã nạp ${stopSnap.elapsedMinutes} phút dừng máy!`);
                              }}
                            >
                              Lấy {stopSnap.elapsedMinutes}p
                            </Button>
                          )}

                          {(stopSnap.elapsedSeconds > 0 || stopMinutes > 0) && (
                            <button
                              type="button"
                              onClick={() => {
                                setStopTimer(resetPersistentStopTimer());
                                setStopMinutes(0);
                                setStopReason('Không có dừng máy');
                              }}
                              className="flex h-12 w-12 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-600 shadow-sm transition-colors hover:bg-slate-100 hover:text-slate-900"
                              aria-label="Xóa đồng hồ dừng máy"
                            >
                              <RotateCcw className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* 4 Quick Preset Minute Pills + Manual Input */}
                    <div className="grid grid-cols-5 gap-1.5">
                      {[15, 30, 45, 60].map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => {
                            setStopMinutes(m);
                            if (stopReason === 'Không có dừng máy') {
                              setStopReason('Chờ phôi / Chờ cẩu');
                            }
                          }}
                          className={`font-mono-num min-h-[48px] rounded-xl border text-xs font-extrabold transition-colors ${stopMinutes === m
                              ? 'border-amber-400 bg-amber-100 text-amber-900 shadow-sm'
                              : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                            }`}
                        >
                          {m}p
                        </button>
                      ))}
                      <input
                        type="number"
                        min={0}
                        max={480}
                        value={stopMinutes}
                        onChange={(e) =>
                          setStopMinutes(Math.max(0, Math.round(Number(e.target.value) || 0)))
                        }
                        aria-label="Số phút dừng máy"
                        className="font-mono-num min-h-[48px] w-full min-w-0 rounded-xl border border-slate-300 bg-white px-1.5 text-center text-sm font-bold text-amber-800 shadow-sm focus:border-blue-600 focus:outline-none"
                      />
                    </div>

                    {/* Stop Reasons */}
                    <div className="space-y-1.5">
                      {STOP_REASONS.map((r) => (
                        <button
                          key={r.value}
                          type="button"
                          onClick={() => setStopReason(r.value)}
                          className={`flex min-h-[48px] w-full min-w-0 items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-colors ${stopReason === r.value
                              ? 'border-blue-500 bg-blue-50/80 text-slate-900 shadow-sm'
                              : 'border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:bg-slate-50'
                            }`}
                        >
                          <div className="min-w-0">
                            <div className="font-bold text-slate-900">{r.label}</div>
                            <div className="text-[11px] text-slate-600">{r.sub}</div>
                          </div>
                          {r.paid && (
                            <Badge variant="success" className="shrink-0">
                              100% CB
                            </Badge>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Accordion 2: Shift, Overtime & Lights-Out */}
              <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card">
                <button
                  type="button"
                  onClick={() => setOpenShiftSection((v) => !v)}
                  className="flex min-h-[52px] w-full min-w-0 items-center justify-between gap-2 px-3.5 py-2.5 text-left transition-colors hover:bg-slate-50"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <Clock className="h-5 w-5 shrink-0 text-blue-600" />
                    <span className="truncate text-sm font-bold text-slate-900">
                      🌙 Ca làm việc, Tăng ca &amp; Lights-out
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {isSundaySelected && <Badge variant="danger">CN 2.0x</Badge>}
                    {overtimeMinutes > 0 && <Badge variant="info">OT {overtimeMinutes}p</Badge>}
                    {isLightsOut && <Badge variant="purple">🌙 Đêm</Badge>}
                    <ChevronDown
                      className={`h-4 w-4 text-slate-500 transition-transform ${openShiftSection ? 'rotate-180' : ''}`}
                    />
                  </div>
                </button>

                {openShiftSection && (
                  <div className="space-y-3 border-t border-slate-200 bg-slate-50/70 p-3.5">
                    {/* Work Date + Auto Sunday Detection */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="text-xs font-bold text-slate-700">
                        Ngày làm việc (Giờ VN):
                      </label>
                      <div className="flex items-center gap-2">
                        {isSundaySelected && (
                          <Badge variant="warning">🌞 Chủ nhật hệ số 2.0x</Badge>
                        )}
                        <input
                          type="date"
                          value={workDate}
                          onChange={(e) => setWorkDate(e.target.value)}
                          className="font-mono-num min-h-[48px] rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold text-slate-900 shadow-sm focus:border-blue-600 focus:outline-none"
                        />
                      </div>
                    </div>

                    {/* 4 Shift Buttons */}
                    <div className="grid grid-cols-2 gap-2">
                      {SHIFT_OPTIONS.map((sh) => (
                        <button
                          key={sh.value}
                          type="button"
                          onClick={() => {
                            setShiftType(sh.value);
                            const preset = getShiftPresetTimes(sh.value);
                            setStartTime(preset.startTime);
                            setEndTime(preset.endTime);
                          }}
                          className={`flex min-h-[48px] min-w-0 flex-col items-start justify-center rounded-xl border px-3 py-1.5 text-left transition-colors ${shiftType === sh.value
                              ? 'border-blue-500 bg-blue-50 text-slate-900 shadow-sm'
                              : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                            }`}
                        >
                          <span className="truncate text-xs font-extrabold">{sh.shortLabel}</span>
                          <span className="font-mono-num text-[11px] font-semibold text-blue-700">
                            {sh.badge}
                          </span>
                        </button>
                      ))}
                    </div>

                    {/* Spacious Start/End Time Inputs (Never clips minutes!) */}
                    <div className="grid grid-cols-2 gap-2.5">
                      <div className="min-w-0">
                        <label className="mb-1 block text-xs font-bold text-slate-700">
                          Giờ bắt đầu ca
                        </label>
                        <input
                          type="time"
                          value={startTime}
                          onChange={(e) => setStartTime(e.target.value)}
                          className="font-mono-num min-h-[48px] w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold text-slate-900 shadow-sm focus:border-blue-600 focus:outline-none"
                        />
                      </div>
                      <div className="min-w-0">
                        <label className="mb-1 block text-xs font-bold text-slate-700">
                          Giờ kết thúc ca
                        </label>
                        <input
                          type="time"
                          value={endTime}
                          onChange={(e) => setEndTime(e.target.value)}
                          className="font-mono-num min-h-[48px] w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold text-slate-900 shadow-sm focus:border-blue-600 focus:outline-none"
                        />
                      </div>
                    </div>

                    {/* Overtime Stepper (15m steps, 0 - 240m) */}
                    <div>
                      <div className="mb-1.5 flex items-center justify-between text-xs font-bold text-slate-700">
                        <span>Tăng ca (Bước 15 phút · Tối đa 240p)</span>
                        <span className="font-mono-num text-blue-700">
                          {overtimeMinutes} phút ({(overtimeMinutes / 60).toFixed(2)}h)
                        </span>
                      </div>
                      <div className="grid grid-cols-5 gap-1.5">
                        {[0, 60, 120, 180, 240].map((ot) => (
                          <button
                            key={ot}
                            type="button"
                            onClick={() => setOvertimeMinutes(ot)}
                            className={`font-mono-num min-h-[48px] rounded-xl border text-xs font-extrabold transition-colors ${overtimeMinutes === ot
                                ? 'border-blue-500 bg-blue-50 text-blue-800 shadow-sm'
                                : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                              }`}
                          >
                            {ot}p
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Lights-Out Night Run Toggle */}
                    <button
                      type="button"
                      role="switch"
                      aria-checked={isLightsOut}
                      onClick={() => setIsLightsOut((v) => !v)}
                      className={`flex min-h-[52px] w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-colors ${isLightsOut
                          ? 'border-violet-400 bg-violet-50 text-violet-900 shadow-sm'
                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Moon className="h-5 w-5 shrink-0 text-violet-600" />
                        <div className="min-w-0">
                          <div className="text-xs font-extrabold text-slate-900">
                            🌙 Chạy tự động qua đêm (Lights-out Machining)
                          </div>
                          <div className="text-[11px] text-slate-600">
                            Gá phôi lớn chu kỳ dài để máy CNC tự chạy không người trực
                          </div>
                        </div>
                      </div>
                      <Badge variant={isLightsOut ? 'purple' : 'neutral'}>
                        {isLightsOut ? 'ĐANG BẬT' : 'TẮT'}
                      </Badge>
                    </button>
                  </div>
                )}
              </div>

              {/* Accordion 3: Cutting Tools & 1-for-1 Swap */}
              <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card">
                <button
                  type="button"
                  onClick={() => setOpenToolSection((v) => !v)}
                  className="flex min-h-[52px] w-full min-w-0 items-center justify-between gap-2 px-3.5 py-2.5 text-left transition-colors hover:bg-slate-50"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <Wrench className="h-5 w-5 shrink-0 text-emerald-600" />
                    <span className="truncate text-sm font-bold text-slate-900">
                      🔪 Dao cụ &amp; Đổi chíp 1-đổi-1
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Badge variant={toolEdgesState.isEdgesDirty ? 'warning' : 'neutral'}>
                      {toolCode || 'Chưa chọn'} · {formatNumber(toolEdgesState.edgesUsed)} cạnh
                    </Badge>
                    <ChevronDown
                      className={`h-4 w-4 text-slate-500 transition-transform ${openToolSection ? 'rotate-180' : ''}`}
                    />
                  </div>
                </button>

                {openToolSection && (
                  <div className="space-y-3 border-t border-slate-200 bg-slate-50/70 p-3.5">
                    <button
                      type="button"
                      onClick={() => setActivePicker('TOOL')}
                      className="flex min-h-[50px] w-full min-w-0 items-center justify-between gap-2 rounded-xl border border-slate-300 bg-white p-3 text-left shadow-sm transition-colors hover:border-blue-400 hover:bg-blue-50/40"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-[11px] font-medium text-slate-600">Mã mảnh dao cụ đang dùng</div>
                        <div className="truncate text-sm font-bold text-slate-900">
                          {selectedTool
                            ? `${selectedTool.code} — ${selectedTool.name} (Tồn: ${selectedTool.stockQty ?? 0})`
                            : toolCode || 'Chọn mã dao cụ (63 mã)...'}
                        </div>
                      </div>
                      <ChevronRight className="h-5 w-5 shrink-0 text-slate-500" />
                    </button>

                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-bold text-slate-700">
                          Số cạnh dao tiêu hao thực tế:
                        </span>
                        {toolEdgesState.isEdgesDirty ? (
                          <button
                            type="button"
                            onClick={() =>
                              setToolEdgesState(
                                syncAutoToolEdges(
                                  toolEdgesState,
                                  okQty,
                                  selectedOp?.stdEdgesPerPcs ?? 0,
                                  true
                                )
                              )
                            }
                            className="font-semibold text-amber-800 underline hover:text-amber-950"
                          >
                            Đã sửa tay — Đặt lại theo ĐM
                          </button>
                        ) : (
                          <span className="text-[11px] text-slate-600">
                            Tự động = {okQty} SP × {selectedOp?.stdEdgesPerPcs ?? 0} cạnh/SP
                          </span>
                        )}
                      </div>
                      <input
                        type="number"
                        min={0}
                        step="any"
                        value={toolEdgesState.edgesUsed}
                        onChange={(e) =>
                          setToolEdgesState((prev) =>
                            applyManualToolEdges(prev, Number(e.target.value))
                          )
                        }
                        className="font-mono-num min-h-[48px] w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold text-emerald-700 shadow-sm focus:border-blue-600 focus:outline-none"
                      />
                    </div>

                    {/* 1-for-1 Insert Swap Box */}
                    <div className="space-y-2.5 rounded-xl border border-blue-200 bg-blue-50/50 p-3">
                      <div className="text-xs font-extrabold uppercase text-blue-800">
                        🔄 Cấp Phát Đổi Mảnh Chíp Mới (Quy tắc 1-Đổi-1)
                      </div>
                      <button
                        type="button"
                        onClick={() => setOldInsertReturned((v) => !v)}
                        className="flex min-h-[48px] w-full items-center justify-between gap-2 rounded-xl border border-slate-300 bg-white px-3 text-left text-xs font-semibold text-slate-800 shadow-sm"
                      >
                        <span>Đã nộp lại xác mảnh chíp mòn/vỡ cũ 1-1</span>
                        <Badge variant={oldInsertReturned ? 'success' : 'danger'}>
                          {oldInsertReturned ? 'ĐÃ TRẢ XÁC' : 'CHƯA TRẢ'}
                        </Badge>
                      </button>
                      <input
                        type="text"
                        value={swapReason}
                        onChange={(e) => setSwapReason(e.target.value)}
                        placeholder="Lý do đổi chíp..."
                        className="min-h-[48px] w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 text-xs text-slate-900 shadow-sm placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
                      />
                      <Button
                        type="button"
                        variant="secondary"
                        size="lg"
                        disabled={swappingTool}
                        onClick={() => void handleToolSwap()}
                        className="w-full border-blue-300 text-blue-700 hover:bg-blue-50"
                      >
                        <Wrench className="h-4 w-4 text-blue-600" />
                        {swappingTool ? 'Đang ghi nhận kho dao...' : `Đổi 1 Mảnh [${toolCode || 'Dao'}] Mới Ngay`}
                      </Button>
                    </div>
                  </div>
                )}
              </div>

              {/* Accordion 4: Photo Proof & Shift Handover Note */}
              <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card">
                <button
                  type="button"
                  onClick={() => setOpenPhotoSection((v) => !v)}
                  className="flex min-h-[52px] w-full min-w-0 items-center justify-between gap-2 px-3.5 py-2.5 text-left transition-colors hover:bg-slate-50"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <Camera className="h-5 w-5 shrink-0 text-violet-600" />
                    <span className="truncate text-sm font-bold text-slate-900">
                      📸 Ảnh minh chứng &amp; Ghi chú bàn giao ca
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {(photoBase64 || handoverNote.trim()) && (
                      <Badge variant="purple">Đã đính kèm</Badge>
                    )}
                    <ChevronDown
                      className={`h-4 w-4 text-slate-500 transition-transform ${openPhotoSection ? 'rotate-180' : ''}`}
                    />
                  </div>
                </button>

                {openPhotoSection && (
                  <div className="space-y-3 border-t border-slate-200 bg-slate-50/70 p-3.5">
                    <div>
                      <label className="mb-1.5 block text-xs font-bold text-slate-700">
                        Ảnh chụp chi tiết hoàn thành / biên bản đo (Tự nén nhẹ &lt;300KB)
                      </label>
                      <div className="flex flex-wrap items-center gap-2">
                        <label className="inline-flex min-h-[48px] flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl border border-blue-300 bg-blue-50 px-4 text-xs font-extrabold text-blue-700 transition-colors hover:bg-blue-100">
                          <Camera className="h-4 w-4 text-blue-600" />
                          <span>
                            {compressingPhoto
                              ? 'Đang nén ảnh...'
                              : photoBase64
                                ? 'Chụp / Chọn lại ảnh khác'
                                : '📷 Chụp / Tải Ảnh Minh Chứng'}
                          </span>
                          <input
                            type="file"
                            accept="image/*"
                            capture="environment"
                            onChange={handlePhotoChange}
                            className="hidden"
                          />
                        </label>
                        {photoBase64 && (
                          <button
                            type="button"
                            onClick={() => setPhotoBase64('')}
                            className="flex h-12 w-12 items-center justify-center rounded-xl border border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100"
                            aria-label="Xóa ảnh đính kèm"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                      {photoBase64 && (
                        <img
                          src={photoBase64}
                          alt="Ảnh minh chứng sản phẩm"
                          className="mt-2 max-h-48 w-auto rounded-xl border border-slate-200 object-contain shadow-sm"
                        />
                      )}
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-bold text-slate-700">
                        Mã lô phôi / Vật liệu truy xuất (Lot Traceability)
                      </label>
                      <input
                        type="text"
                        value={materialLot}
                        onChange={(e) => setMaterialLot(e.target.value)}
                        placeholder="VD: LOT-VICO-2610-001"
                        className="font-mono-num min-h-[48px] w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 shadow-sm placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-bold text-amber-800">
                        Ghi chú bàn giao cho ca sau (Sẽ hiện Banner Vàng trên máy {machineName})
                      </label>
                      <textarea
                        rows={2}
                        value={handoverNote}
                        onChange={(e) => setHandoverNote(e.target.value)}
                        placeholder="VD: Đang gá dở phôi số 4, chú ý bù mòn dao T03 -0.02mm..."
                        className="w-full min-w-0 rounded-xl border border-slate-300 bg-white p-3 text-sm text-slate-900 shadow-sm placeholder:text-slate-400 focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-500/15"
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Critical Low Quota Alert Banner */}
            {okQty > 0 && effectivePayroll.kpiPct < 50 && stopMinutes === 0 && (
              <div className="rounded-2xl border-2 border-rose-500 bg-rose-50 p-3.5 text-xs text-rose-900 shadow-sm animate-pulse">
                <div className="flex items-center gap-2 font-black text-rose-700 text-sm">
                  <AlertTriangle className="h-5 w-5 shrink-0 text-rose-600" />
                  <span>CẢNH BÁO ĐỊNH MỨC CA: SẢN LƯỢNG RẤT THẤP ({effectivePayroll.kpiPct}% ĐM)</span>
                </div>
                <p className="mt-1 leading-relaxed">
                  Sản lượng <strong>{okQty} SP</strong> trong ca làm việc không đạt định mức tối thiểu (chỉ đạt {effectivePayroll.kpiPct}%). Nếu máy bị dừng do gá mẫu, đứt dây, chờ phôi hoặc sự cố kỹ thuật, bạn <strong>bắt buộc phải nhập số phút và lý do dừng máy</strong> ở mục 4 để hệ thống trừ thời gian rỗng và bảo lưu mức lương ca chuẩn!
                </p>
              </div>
            )}

            {/* 7. PRIMARY 56PX SUBMIT REPORT BUTTON */}
            <button
              type="button"
              disabled={submittingReport}
              onClick={() => void handleSubmitReport()}
              className="flex min-h-[56px] w-full min-w-0 items-center justify-center gap-2.5 rounded-2xl border border-emerald-600 bg-emerald-600 px-5 py-3.5 text-base font-black tracking-wide text-white shadow-md shadow-emerald-600/20 transition-all hover:bg-emerald-700 active:scale-[0.99] disabled:opacity-60"
            >
              <Rocket className="h-6 w-6 shrink-0" />
              <span className="truncate">
                {submittingReport
                  ? 'ĐANG GHI NHẬN SẢN LƯỢNG...'
                  : `🚀 GỬI BÁO CÁO SẢN LƯỢNG (+${formatVnd(effectivePayroll.turnTotalIncome)})`}
              </span>
            </button>
          </>
        )}

        {/* ==================== TAB 2: 📋 LỆNH SX & DUYỆT CON ĐẦU (FAI) ==================== */}
        {activeTab === 'ORDERS_FAI' && (
          <div className="space-y-3">
            <Card className="space-y-3 border-slate-200 bg-white p-3 sm:p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-extrabold text-slate-900">
                  📋 Lệnh Sản Xuất Mở &amp; Duyệt Mẫu Đầu (FAI)
                </h2>
                <Badge variant={pendingFaiCount > 0 ? 'warning' : 'success'}>
                  {pendingFaiCount} lô chờ FAI (SL &ge; 5)
                </Badge>
              </div>

              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { id: 'ALL', label: `Đơn mở (${ordersList.filter((o) => o.remainQty > 0).length})` },
                    { id: 'PENDING_FAI', label: `Chờ FAI (${pendingFaiCount})` },
                    { id: 'SCHEDULE', label: `Lịch máy (${schedulesList.length})` },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setOrdersFilter(f.id)}
                    className={`min-h-[48px] rounded-xl border px-2 text-xs font-extrabold transition-colors ${ordersFilter === f.id
                        ? 'border-blue-500 bg-blue-50 text-blue-700 shadow-sm'
                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                      }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              {ordersFilter !== 'SCHEDULE' && (
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                  <input
                    type="text"
                    value={ordersSearch}
                    onChange={(e) => setOrdersSearch(e.target.value)}
                    placeholder="Tìm mã PO, khách hàng, bản vẽ..."
                    className="min-h-[48px] w-full min-w-0 rounded-xl border border-slate-300 bg-slate-50 pl-10 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/15"
                  />
                </div>
              )}
            </Card>

            {ordersFilter === 'SCHEDULE' ? (
              <div className="space-y-2.5">
                {schedulesList.map((sch) => (
                  <Card key={sch.id} className="space-y-2.5 border-slate-200 bg-white p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <Badge variant="info">{sch.machineName}</Badge>
                        <Badge variant="neutral">{sch.shiftType}</Badge>
                        {sch.isLightsOut === 1 && <Badge variant="purple">🌙 Lights-out</Badge>}
                      </div>
                      <span className="font-mono-num text-xs font-bold text-emerald-700">
                        KH: {sch.plannedQty} SP ({sch.plannedHours}h)
                      </span>
                    </div>
                    <div className="break-words text-sm font-extrabold text-slate-900">
                      {sch.poId} — {sch.productName || 'Chi tiết cơ khí'}
                    </div>
                    <div className="text-xs text-slate-600">
                      Nguyên công: <strong className="text-blue-700">{sch.ncId}</strong> —{' '}
                      {sch.opName} · Dao: {sch.toolCode || '—'}
                    </div>
                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <Button
                        type="button"
                        variant="primary"
                        size="lg"
                        onClick={() => handleQrDetected(`GCCK|${sch.poId}|${sch.ncId}`)}
                      >
                        ⚡ Nạp Báo Cáo SX
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="lg"
                        onClick={() => navigateTo(`/print/traveler/${encodeURIComponent(sch.poId)}`)}
                      >
                        <Printer className="h-4 w-4" /> In Phiếu QR
                      </Button>
                    </div>
                  </Card>
                ))}
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredTab2Orders.slice(0, 60).map((po) => {
                  const pct =
                    po.qtyPo > 0 ? Math.min(100, Math.round((po.finishedQty / po.qtyPo) * 100)) : 0;
                  const needsFai = po.qtyPo >= 5 && po.faiStatus !== 'FAI_PASSED';
                  return (
                    <Card key={po.poId} className="space-y-2.5 border-slate-200 bg-white p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 font-mono-num text-xs font-extrabold text-blue-700">
                            {po.poId}
                          </span>
                          <Badge variant="neutral">{po.customer}</Badge>
                          {po.faiStatus === 'FAI_PASSED' ? (
                            <Badge variant="success">✅ Đã duyệt FAI</Badge>
                          ) : needsFai ? (
                            <Badge variant="warning">⏳ Chờ duyệt FAI</Badge>
                          ) : (
                            <Badge variant="neutral">Lô &lt; 5 SP</Badge>
                          )}
                        </div>
                        <span className="font-mono-num text-xs font-medium text-slate-600">
                          Hạn: {formatDateVn(po.dueDate)}
                        </span>
                      </div>

                      <div className="break-words text-sm font-extrabold text-slate-900">
                        {po.productName}
                      </div>

                      <div className="space-y-1">
                        <div className="flex justify-between font-mono-num text-xs text-slate-700">
                          <span>
                            Hoàn thành: <strong>{po.finishedQty}</strong> / {po.qtyPo} SP (WIP:{' '}
                            {po.wipQty})
                          </span>
                          <span className="font-bold">{pct}%</span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
                          <div
                            className="h-full rounded-full bg-emerald-500 transition-all"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-3">
                        <Button
                          type="button"
                          variant="primary"
                          size="lg"
                          onClick={() => {
                            handleSelectPo(po.poId);
                            setActiveTab('REPORT');
                            toast.info(`Đã nạp Lệnh SX ${po.poId}`);
                          }}
                        >
                          ⚡ Báo Cáo PO
                        </Button>

                        <Button
                          type="button"
                          variant={needsFai ? 'warning' : 'secondary'}
                          size="lg"
                          onClick={() => setFaiTargetPo(po)}
                        >
                          <ClipboardCheck className="h-4 w-4" />
                          {po.faiStatus === 'FAI_PASSED' ? 'Ký lại FAI' : 'Duyệt Con Đầu'}
                        </Button>

                        <Button
                          type="button"
                          variant="secondary"
                          size="lg"
                          onClick={() => {
                            handleSelectPo(po.poId);
                            setDrawingModalOpen(true);
                          }}
                          className="font-bold text-blue-700 hover:text-blue-800"
                        >
                          <FileText className="h-4 w-4 text-blue-600" /> Bản Vẽ
                        </Button>

                        <Button
                          type="button"
                          variant="secondary"
                          size="lg"
                          onClick={() =>
                            navigateTo(`/print/traveler/${encodeURIComponent(po.poId)}`)
                          }
                        >
                          <Printer className="h-4 w-4" /> Phiếu QR
                        </Button>
                      </div>
                    </Card>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ==================== TAB 3: 💰 LƯƠNG & LỊCH SỬ CÁ NHÂN ==================== */}
        {activeTab === 'SALARY_HISTORY' && (
          <div className="space-y-3">
            {/* Personal Summary Card */}
            <Card className="space-y-3 border-slate-200 bg-white p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-bold uppercase tracking-wider text-emerald-700">
                    Hồ Sơ Thu Nhập Cá Nhân (Bảo Mật 1-1)
                  </div>
                  <h2 className="mt-0.5 truncate text-lg font-extrabold text-slate-900">
                    {user ? `${user.name} (${user.workerId})` : 'Chưa đăng nhập'}
                  </h2>
                  <p className="text-xs text-slate-600">
                    {user ? `${user.title} · Chế độ: ${user.salaryMode}` : 'Vui lòng mở khóa PIN'}
                  </p>
                </div>
                <ShieldCheck className="h-7 w-7 shrink-0 text-emerald-600" />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3">
                  <div className="text-[11px] font-semibold text-emerald-800">
                    Thu nhập đã ghi nhận hôm nay
                  </div>
                  <div className="font-mono-num tabular-nums mt-1 text-xl font-black text-emerald-700">
                    {formatVnd(myTodayIncome)}
                  </div>
                </div>
                <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3">
                  <div className="text-[11px] font-semibold text-blue-800">
                    Số phiếu đã gửi gần đây
                  </div>
                  <div className="font-mono-num tabular-nums mt-1 text-xl font-black text-blue-700">
                    {myRecentLogs.length} lượt
                  </div>
                </div>
              </div>
            </Card>

            {/* Hàng Đợi Đồng Bộ Ngoại Tuyến */}
            {outboxItems.length > 0 && (
              <Card className="space-y-2.5 border-amber-300 bg-amber-50/80 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-sm font-extrabold text-amber-900">
                    🟠 Hàng Đợi Ngoại Tuyến ({outboxItems.length} phiếu chờ đồng bộ)
                  </div>
                  <Button
                    type="button"
                    variant="warning"
                    size="lg"
                    disabled={syncingOutbox}
                    onClick={() => void handleManualFlushOutbox()}
                  >
                    <RefreshCw className={`h-4 w-4 ${syncingOutbox ? 'animate-spin' : ''}`} />
                    Đồng bộ ngay
                  </Button>
                </div>
                {outboxItems.map((q) => (
                  <div
                    key={q.recordUid}
                    className="rounded-lg border border-amber-200 bg-white p-2.5 text-xs text-slate-800 shadow-sm"
                  >
                    <div className="font-mono-num font-bold text-amber-800">{q.recordUid}</div>
                    <div>
                      PO: {q.payload.poId} · NC: {q.payload.ncId} · Đạt: {q.payload.okQty} OK /{' '}
                      {q.payload.scrapQty || 0} NG
                    </div>
                  </div>
                ))}
              </Card>
            )}

            {/* Personal / Factory Recent Logs */}
            <Card className="space-y-2.5 border-slate-200 bg-white p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
                  <History className="h-4 w-4 text-blue-600" />
                  <span>
                    {effectiveLogViewMode === 'ALL'
                      ? 'Lịch Sử Báo Cáo Toàn Xưởng'
                      : 'Lịch Sử Báo Cáo Của Tôi'}
                  </span>
                </h3>
                <div className="flex items-center gap-2">
                  <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-[11px] font-bold">
                    <button
                      type="button"
                      onClick={() => setLogViewMode('MY')}
                      className={`rounded-md px-2 py-0.5 transition-colors ${effectiveLogViewMode === 'MY' ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                        }`}
                    >
                      Của tôi ({personalLogs.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setLogViewMode('ALL')}
                      className={`rounded-md px-2 py-0.5 transition-colors ${effectiveLogViewMode === 'ALL' ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                        }`}
                    >
                      Toàn xưởng ({allFactoryLogs.length})
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadBootstrapData(false)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                    title="Tải lại báo cáo mới nhất từ Cloud"
                  >
                    <RefreshCw className={`h-3 w-3 ${loadingBootstrap ? 'animate-spin text-blue-600' : ''}`} />
                    <span>Tải lại</span>
                  </button>
                  <span className="text-xs font-bold text-slate-600">
                    {myRecentLogs.length} bản ghi
                  </span>
                </div>
              </div>

              {myRecentLogs.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 py-8 text-center text-xs text-slate-500 space-y-2">
                  <p>
                    {loadingBootstrap
                      ? 'Đang đồng bộ dữ liệu báo cáo từ Cloud...'
                      : `Chưa có phiếu báo cáo nào trong mục đang chọn của ${user?.name || 'bạn'}.`}
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    {effectiveLogViewMode === 'MY' && allFactoryLogs.length > 0 && (
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => setLogViewMode('ALL')}
                      >
                        Xem lịch sử Toàn xưởng ({allFactoryLogs.length} phiếu)
                      </Button>
                    )}
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void loadBootstrapData(false)}
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${loadingBootstrap ? 'animate-spin' : ''}`} />
                      Đồng bộ từ Cloud ngay
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  {myRecentLogs.map((log) => (
                    <div
                      key={log.id}
                      className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono-num text-xs font-bold text-blue-700 bg-blue-50/80 px-2 py-0.5 rounded border border-blue-200">
                            📅 {log.workDate ? `${log.workDate.slice(8, 10)}/${log.workDate.slice(5, 7)}` : ''}
                            {log.shiftType ? ` · ${log.shiftType.split(' ')[0]}` : ''}
                            {log.timeStr && log.timeStr.includes(':') ? ` (${log.timeStr.slice(-5)})` : ''}
                          </span>
                          <Badge variant="neutral">{log.machineName}</Badge>
                          {(log.workerName || log.workerId) && (
                            <span className="text-[11px] font-bold text-slate-700 bg-slate-200/80 px-1.5 py-0.5 rounded">
                              👤 {log.workerName || log.workerId}
                            </span>
                          )}
                        </div>
                        <span className="font-mono-num tabular-nums text-sm font-extrabold text-emerald-700">
                          +{formatVnd(log.income)}
                        </span>
                      </div>
                      <div className="break-words text-xs font-bold text-slate-900">
                        [{log.poId}] {log.ncId} — {log.opName} ({log.productName})
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                        <span className="font-mono-num">
                          OK: <strong className="text-emerald-700">{log.okQty}</strong> · Sửa:{' '}
                          {log.reworkQty} · NG:{' '}
                          <strong className="text-rose-700">{log.scrapQty}</strong>
                          {log.stopMinutes > 0 ? ` · Dừng: ${log.stopMinutes}p` : ''}
                        </span>
                        {(() => {
                          const ok = Number(log.okQty || 0);
                          const rework = Number(log.reworkQty || 0);
                          const scrap = Number(log.scrapQty || 0);
                          const stopMin = Number(log.stopMinutes || 0);
                          const stdSec = Number(log.stdSeconds || 1800);

                          // ĐỊNH MỨC KHOÁN MÁY: tính trên tổng số sản phẩm đã gia công (OK + Sửa + NG)
                          const totalMachined = ok + rework + scrap;
                          const earnedSec = totalMachined * stdSec;
                          const netSec = Math.max(1, 28800 - stopMin * 60);
                          const actualKpi = Math.round((earnedSec / netSec) * 10000) / 100;

                          const fmtPct = (val: number) => {
                            const r = Math.round(val * 100) / 100;
                            if (Math.abs(r - Math.round(r)) < 0.01) return `${Math.round(r)}%`;
                            return `${r.toFixed(2).replace(/\.?0+$/, '')}%`;
                          };

                          const defectDetail =
                            rework > 0 || scrap > 0
                              ? ` (${ok} OK${rework > 0 ? `, ${rework} Sửa` : ''}${scrap > 0 ? `, ${scrap} NG` : ''})`
                              : '';

                          const mName = (log.machineName || '').trim();
                          const isSecondMach = log.machineMode === 'SECOND';
                          const sKey = `${log.workerId || user?.workerId}_${log.workDate || 'today'}_${(log.shiftType || 'ca').slice(0, 4)}`;
                          const mKey = `${sKey}_${mName}_${isSecondMach ? 'SECOND' : 'FIRST'}`;

                          const mStats = machineAggregatedKpiMap.get(mKey);
                          const sStats = shiftAggregatedKpiMap.get(sKey);

                          const mNetSec = Math.max(1, 28800 - (mStats?.totalStopMin || 0) * 60);
                          const sMainNetSec = Math.max(1, 28800 - (sStats?.mainStopMin || 0) * 60);

                          const mTotalKpi = mStats
                            ? Math.round((mStats.totalEarnedSec / mNetSec) * 10000) / 100
                            : actualKpi;
                          const sMainTotalKpi = sStats
                            ? Math.round((sStats.mainEarnedSec / sMainNetSec) * 10000) / 100
                            : actualKpi;

                          const hasMultiJobsOnMachine = Boolean(mStats && mStats.logsCount > 1);
                          const canCombineMainShift = Boolean(
                            !isSecondMach &&
                              sStats &&
                              sStats.mainMachinesCount > 1 &&
                              !sStats.anyMainOver100
                          );
                          const prefix = isSecondMach ? 'Máy phụ' : 'Máy';

                          let displayStatus = log.kpiStatus;
                          let isCritical = false;
                          let isWarning = false;

                          if (totalMachined === 0 && stopMin === 0) {
                            displayStatus = `🚨 ${prefix} 0% ĐM`;
                            isCritical = true;
                          } else if (hasMultiJobsOnMachine) {
                            if (mTotalKpi >= 100) {
                              displayStatus = `✅ ${prefix} đạt ${fmtPct(mTotalKpi)} (Mã này: ${fmtPct(actualKpi)}${defectDetail})`;
                            } else if (canCombineMainShift && sMainTotalKpi >= 100) {
                              displayStatus = `✅ Mã này: ${fmtPct(actualKpi)} (Máy: ${fmtPct(mTotalKpi)} · Ghép ca: ${fmtPct(sMainTotalKpi)})${defectDetail}`;
                            } else if (mTotalKpi < 50 && (mStats?.totalStopMin || 0) === 0) {
                              displayStatus = `🚨 Mã này: ${fmtPct(actualKpi)} (Tổng ${prefix.toLowerCase()}: ${fmtPct(mTotalKpi)} < 100%)${defectDetail}`;
                              isCritical = true;
                            } else {
                              displayStatus = `⚠️ Mã này: ${fmtPct(actualKpi)} (Tổng ${prefix.toLowerCase()}: ${fmtPct(mTotalKpi)} < 100%)${defectDetail}`;
                              isWarning = true;
                            }
                          } else {
                            if (actualKpi >= 100) {
                              displayStatus = `✅ ${prefix} đạt ${fmtPct(actualKpi)} ĐM${defectDetail}`;
                            } else if (canCombineMainShift && sMainTotalKpi >= 100) {
                              displayStatus = `✅ Đạt ${fmtPct(actualKpi)} ĐM (Ghép 2 máy: ${fmtPct(sMainTotalKpi)})${defectDetail}`;
                            } else if (actualKpi < 50 && stopMin === 0) {
                              displayStatus = `🚨 ${prefix} rất thấp (${fmtPct(actualKpi)} ĐM)${defectDetail}`;
                              isCritical = true;
                            } else {
                              displayStatus = `⚠️ ${prefix} chưa đạt (${fmtPct(actualKpi)} < 100%)${defectDetail}`;
                              isWarning = true;
                            }
                          }

                          return (
                            <div className="flex items-center gap-1">
                              {isCritical ? (
                                <span className="inline-flex items-center gap-1 rounded border border-rose-300 bg-rose-50 px-2 py-0.5 text-[10px] font-extrabold text-rose-700 animate-pulse">
                                  {displayStatus}
                                </span>
                              ) : isWarning ? (
                                <span className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                                  {displayStatus}
                                </span>
                              ) : (
                                <Badge variant="success">{displayStatus}</Badge>
                              )}
                              {log.qcStatus !== 'PASSED' && (
                                <Badge variant="warning">{log.qcStatus}</Badge>
                              )}
                            </div>
                          );
                        })()}
                      </div>
                      {log.photoUrl && (
                        <a
                          href={log.photoUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 underline hover:text-blue-800"
                        >
                          📸 Xem ảnh đính kèm
                        </a>
                      )}

                      {/* Thao tác Sửa & Xóa phiếu */}
                      <div className="flex items-center justify-between border-t border-slate-200/80 pt-2 mt-1">
                        <div className="text-[11px] font-semibold text-slate-500">
                          {log.isVoided === 1 ? (
                            <span className="inline-flex items-center gap-1 font-bold text-rose-600 bg-rose-50 px-2 py-0.5 rounded border border-rose-200">
                              🚫 Phiếu đã hủy (Không tính lương)
                            </span>
                          ) : (
                            <span className="text-slate-500">
                              Đơn giá:{' '}
                              {formatVnd(
                                log.okQty && log.income
                                  ? Math.round(log.income / log.okQty)
                                  : Math.round(
                                    (Number(
                                      operationsList.find((o) => o.ncId === log.ncId)?.stdSeconds ??
                                      log.stdSeconds ??
                                      0
                                    )) * (user?.costPerSec || 13.37)
                                  )
                              )}
                              /SP
                            </span>
                          )}
                        </div>

                        {(!log.isVoided || isManagerOrLeader) && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setEditingLog(log)}
                              className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50/90 px-2.5 py-1 text-xs font-bold text-blue-700 hover:bg-blue-100 hover:border-blue-300 transition-colors shadow-2xs"
                              title="Sửa lại nguyên công, máy hoặc số lượng"
                            >
                              <Edit3 className="h-3 w-3" />
                              Sửa
                            </button>
                            <button
                              type="button"
                              disabled={deletingLogId === log.id}
                              onClick={() => void handleDeleteLog(log)}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50/90 px-2.5 py-1 text-xs font-bold text-rose-700 hover:bg-rose-100 hover:border-rose-300 transition-colors shadow-2xs disabled:opacity-50"
                              title="Xóa phiếu báo cáo này và trừ lại lương"
                            >
                              {deletingLogId === log.id ? (
                                <RefreshCw className="h-3 w-3 animate-spin" />
                              ) : (
                                <Trash2 className="h-3 w-3" />
                              )}
                              Xóa
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            {/* Optional Advanced Telegram 1-1 Link (Default Collapsed) */}
            <details className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-card">
              <summary className="cursor-pointer text-xs font-bold text-slate-600">
                ⚙️ Tùy chọn nâng cao: Nhận phiếu lương tự động qua tin nhắn (Cài đặt sau)
              </summary>
              <div className="mt-3 space-y-2.5 border-t border-slate-100 pt-3">
                <p className="text-xs text-slate-600">
                  Liên kết tài khoản cá nhân để tự động nhận biên lai xác nhận sản lượng và thu nhập ca riêng tư 1-1.
                </p>
                <Button
                  type="button"
                  variant="secondary"
                  size="lg"
                  onClick={() => setTelegramModalOpen(true)}
                  className="w-full"
                >
                  <MessageCircle className="h-4 w-4 text-blue-600" />
                  {user?.isLinked
                    ? `Đã nối Telegram 1-1 (Chat ID: ${user.chatId}) — Bấm để đổi`
                    : '📲 Cài đặt nhận phiếu lương ca qua Telegram 1-1'}
                </Button>
              </div>
            </details>
          </div>
        )}
      </main>

      {/* ==================== FIXED 64PX BOTTOM NAVIGATION BAR ==================== */}
      <nav
        aria-label="Điều hướng Cổng Công Nhân"
        className="no-print fixed bottom-0 left-0 right-0 z-40 h-16 border-t border-slate-200 bg-white/95 backdrop-blur shadow-[0_-2px_10px_rgba(15,23,42,0.05)]"
      >
        <div className="mx-auto grid h-full max-w-3xl grid-cols-3 items-center gap-1 px-2">
          <button
            type="button"
            onClick={() => setActiveTab('REPORT')}
            className={`flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-xl text-xs transition-colors ${activeTab === 'REPORT'
                ? 'bg-blue-50 font-extrabold text-blue-700'
                : 'font-bold text-slate-500 hover:text-slate-800'
              }`}
          >
            <CheckCircle2 className="h-5 w-5" />
            <span className="truncate">⚡ Báo Cáo SX</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('ORDERS_FAI')}
            className={`relative flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-xl text-xs transition-colors ${activeTab === 'ORDERS_FAI'
                ? 'bg-blue-50 font-extrabold text-blue-700'
                : 'font-bold text-slate-500 hover:text-slate-800'
              }`}
          >
            <ClipboardCheck className="h-5 w-5" />
            <span className="truncate">📋 Lệnh SX &amp; FAI</span>
            {pendingFaiCount > 0 && (
              <span className="font-mono-num absolute right-3 top-1.5 rounded-full bg-amber-500 px-1.5 text-[10px] font-black text-slate-950">
                {pendingFaiCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('SALARY_HISTORY')}
            className={`relative flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-xl text-xs transition-colors ${activeTab === 'SALARY_HISTORY'
                ? 'bg-blue-50 font-extrabold text-blue-700'
                : 'font-bold text-slate-500 hover:text-slate-800'
              }`}
          >
            <Coins className="h-5 w-5" />
            <span className="truncate">💰 Lương &amp; Cá Nhân</span>
            {outboxItems.length > 0 && (
              <span className="font-mono-num absolute right-3 top-1.5 rounded-full bg-amber-500 px-1.5 text-[10px] font-black text-slate-950">
                {outboxItems.length}
              </span>
            )}
          </button>
        </div>
      </nav>

      {/* ==================== MODALS & BOTTOM-SHEET PICKERS ==================== */}
      <QrScannerModal
        open={qrModalOpen}
        onClose={() => setQrModalOpen(false)}
        onDetected={handleQrDetected}
        samplePresets={sampleQrPresets}
      />

      {pickerConfig && (
        <SearchablePickerSheet
          open={Boolean(activePicker)}
          onClose={() => setActivePicker(null)}
          title={pickerConfig.title}
          subtitle={pickerConfig.subtitle}
          options={pickerConfig.options}
          selectedId={pickerConfig.selectedId}
          onSelect={pickerConfig.onSelect}
          categoryChips={pickerConfig.categoryChips}
          categoryTitle={pickerConfig.categoryTitle}
          activeCategory={pickerConfig.activeCategory}
          onCategoryChange={pickerConfig.onCategoryChange}
        />
      )}

      <WorkerGuideModal
        open={guideModalOpen}
        onClose={() => setGuideModalOpen(false)}
      />

      <TelegramLinkModal
        open={telegramModalOpen}
        onClose={() => setTelegramModalOpen(false)}
        user={user}
        botUsername={String(bootstrap?.config?.TELEGRAM_BOT_USERNAME || '')}
        onLinked={async () => {
          await refreshSession();
          await loadBootstrapData(true);
        }}
      />

      <DrawingViewerModal
        open={drawingModalOpen}
        onClose={() => setDrawingModalOpen(false)}
        productName={selectedOp?.productName || selectedProduct?.productName || selectedPo?.productName}
        spId={selectedOp?.spId || selectedProduct?.spId || selectedPo?.spId}
        customer={selectedOp?.customer || selectedProduct?.customer || selectedPo?.customer}
        opName={selectedOp?.opName}
        machineId={machineName}
        drawingUrl={selectedOp?.drawingUrl || selectedProduct?.drawingUrl || selectedPo?.drawingUrl}
        techDocUrl={selectedOp?.setupDocUrl || selectedProduct?.techDocUrl || selectedPo?.techDocUrl}
      />

      <FaiInspectionModal
        open={Boolean(faiTargetPo)}
        onClose={() => setFaiTargetPo(null)}
        po={faiTargetPo}
        operations={operationsList}
        user={user}
        authMode={authMode}
        onSwitchToQc={async () => {
          await quickSwitch({ workerId: 'NV00266' });
          toast.info('Đã chuyển sang quyền Tổ Trưởng / QC (Trần Văn Dũng)');
        }}
        onOpenPinForQc={() => {
          setFaiTargetPo(null);
          openPinModal('NV00266');
        }}
        onSuccess={() => loadBootstrapData(true)}
      />

      <EditReportModal
        isOpen={editingLog !== null}
        onClose={() => setEditingLog(null)}
        log={editingLog}
        operations={operationsList}
        purchaseOrders={ordersList}
        costPerSec={user?.costPerSec}
        salaryMode={user?.salaryMode}
        currentTodayIncome={todayOverrideIncome ?? myTodayIncome}
        onSaveSuccess={(updatedLog, newTodayIncome) => {
          toast.success(
            `Đã sửa thành công phiếu [${updatedLog.ncId}]! Lương khoán mới: +${formatVnd(updatedLog.income)}`
          );
          setTodayOverrideIncome(newTodayIncome);
          setBootstrap((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              recentLogs: prev.recentLogs.map((l) =>
                String(l.id) === String(updatedLog.id) ||
                  (Boolean(l.recordUid) && Boolean(updatedLog.recordUid) && l.recordUid === updatedLog.recordUid)
                  ? { ...l, ...updatedLog }
                  : l
              ),
              todayAccumulated: {
                ...(prev.todayAccumulated || {}),
                [user?.workerId || '']: newTodayIncome,
              },
            };
          });
          void loadBootstrapData(true);
        }}
      />

      {/* Cloud Supabase Configuration Modal */}
      <Modal
        open={cloudModalOpen}
        onClose={() => setCloudModalOpen(false)}
        title="📱 Kết Nối Cloud CSDL Supabase"
        subtitle="Đồng bộ tức thì báo cáo ca giữa điện thoại này và máy tính Quản đốc"
      >
        <div className="space-y-4 text-xs">
          <div className="rounded-xl border border-blue-200 bg-blue-50 p-3 text-slate-700">
            <p className="font-semibold leading-relaxed">
              Khi chạy trên GitHub Pages, mỗi điện thoại cần kết nối với CSDL Cloud Supabase để Quản lý có thể xem được báo cáo theo thời gian thực (Realtime).
            </p>
          </div>

          <div className="space-y-2">
            <label className="block font-bold text-slate-800">
              Cách 1: Quét mã QR từ màn hình Quản Đốc (Khuyên dùng)
            </label>
            <Button
              type="button"
              variant="primary"
              size="lg"
              className="w-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold"
              onClick={() => {
                setCloudModalOpen(false);
                setQrModalOpen(true);
              }}
            >
              <QrCode className="h-4 w-4" />
              <span>Mở Camera Quét Mã QR Cấu Hình</span>
            </Button>
            <p className="text-[11px] text-slate-500">
              Yêu cầu Quản đốc mở tab <strong>Master &amp; Hệ Thống $\rightarrow$ Cấu hình Supabase</strong> và chiếu camera vào mã QR.
            </p>
          </div>

          <div className="border-t border-slate-200 pt-3 space-y-2">
            <label className="block font-bold text-slate-800">
              Cách 2: Dán đường link do Quản đốc gửi (Zalo)
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={cloudInputLink}
                onChange={(e) => setCloudInputLink(e.target.value)}
                placeholder="Dán link chứa sb_url=... vào đây"
                className="font-mono-num flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none"
              />
              <Button
                type="button"
                variant="primary"
                size="sm"
                className="shrink-0 bg-blue-600 hover:bg-blue-700 text-white font-bold"
                onClick={() => handleSaveManualCloudConfig(cloudInputLink)}
              >
                Lưu
              </Button>
            </div>
          </div>

          {cloudConnected && (
            <div className="border-t border-slate-200 pt-3 text-center">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  saveStoredSupabaseConfig('', '');
                  setCloudConnected(false);
                  toast.warning('Đã ngắt kết nối Cloud Supabase.');
                }}
              >
                Ngắt kết nối Cloud trên máy này
              </Button>
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}

export default WorkerPortal;
