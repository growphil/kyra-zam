"use client";

import { useState, useRef } from "react";
import { useParams, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import api, { resolveMediaUrl } from "@/lib/api";
import { toast } from "sonner";
import {
  FileCheck2,
  Search,
  RefreshCw,
  Edit,
  Upload,
  Check,
  X,
  Loader2,
  FileText,
  ExternalLink,
  Building2,
  Calendar,
  Paperclip,
  ShieldCheck,
  AlertCircle,
  Eye,
  CreditCard,
  Package,
  ArrowRight
} from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";

const DOCUMENT_TYPE_OPTIONS = [
  { value: "FINAL_TAX_INVOICE", label: "Final Tax Invoice" },
  { value: "PROFORMA_INVOICE", label: "Proforma / Customs Invoice" },
  { value: "DELIVERY_CHALLAN", label: "Delivery Challan" },
  { value: "LORRY_RECEIPT", label: "Lorry / Freight Receipt" },
  { value: "PHOTOGRAPH", label: "Product / Package Photo" },
  { value: "OTHER", label: "Other Supporting Document" }
];

export default function SuperAdminInvoiceVerifyPage() {
  const params = useParams();
  const router = useRouter();
  const { data: session } = useSession();
  const queryClient = useQueryClient();
  const roleSlug = (params?.role as string) || "superadmin";

  const userRoles: string[] = (session?.user as any)?.roles || [];
  const isSuperAdmin =
    userRoles.includes("SUPERADMIN") ||
    userRoles.includes("ULTRA_ADMIN") ||
    roleSlug === "superadmin";

  const [search, setSearch] = useState("");
  const [selectedIO, setSelectedIO] = useState<any | null>(null);

  // Workbench states
  const [pricingBasis, setPricingBasis] = useState<"AS_PER_CUSTOMS" | "AS_PER_PRICE">("AS_PER_CUSTOMS");
  const [isConfirmAsPerPriceOpen, setIsConfirmAsPerPriceOpen] = useState(false);
  const [paymentMode, setPaymentMode] = useState<"CREDIT" | "PAID" | "PARTIALLY_PAID">("CREDIT");
  const [paymentMethod, setPaymentMethod] = useState("BANK_TRANSFER");
  const [paidAmount, setPaidAmount] = useState<number>(0);
  const [paymentReference, setPaymentReference] = useState("");
  const [approvalRemarks, setApprovalRemarks] = useState("");

  // Extra Document Upload states
  const [extraDocType, setExtraDocType] = useState("FINAL_TAX_INVOICE");
  const [isUploadingDoc, setIsUploadingDoc] = useState(false);
  const extraDocInputRef = useRef<HTMLInputElement | null>(null);

  // Reject states
  const [isRejectBoxOpen, setIsRejectBoxOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");

  // Fetch all pending-approval / pending-verification Invoice Orders for Super Admin
  const { data: queueData, isLoading, isFetching, refetch } = useQuery({
    queryKey: ["procurement-io-superadmin-verify-queue"],
    queryFn: async () => {
      const res = await api.get("/crm/procurement/invoice-orders/pending-approval");
      return res.data?.items || [];
    },
    enabled: isSuperAdmin,
  });

  const pendingOrders: any[] = queueData || [];

  const filteredOrders = pendingOrders.filter((io: any) => {
    const q = search.toLowerCase().trim();
    if (!q) return true;
    return (
      io.ioNumber?.toLowerCase().includes(q) ||
      io.supplierInvoiceNumber?.toLowerCase().includes(q) ||
      io.vendor?.name?.toLowerCase().includes(q) ||
      io.createdBy?.name?.toLowerCase().includes(q)
    );
  });

  const openWorkbench = (io: any) => {
    setSelectedIO(io);
    setPricingBasis(io.pricingBasis === "AS_PER_PRICE" ? "AS_PER_PRICE" : "AS_PER_CUSTOMS");
    setPaymentMode((io.paymentMode as any) || "CREDIT");
    setPaymentMethod(io.paymentMethod || "BANK_TRANSFER");
    setPaidAmount(Number(io.paidAmount || 0));
    setPaymentReference("");
    setApprovalRemarks("");
    setExtraDocType("FINAL_TAX_INVOICE");
    setIsRejectBoxOpen(false);
    setRejectReason("");
  };

  // Upload Extra Document directly onto the selected Invoice Order
  const handleExtraDocUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedIO) return;

    const lowerName = file.name.toLowerCase();
    const allowedExt = [".pdf", ".png", ".jpg", ".jpeg", ".webp"];
    if (!allowedExt.some((ext) => lowerName.endsWith(ext))) {
      toast.error("Unsupported format. Allowed: PDF, PNG, JPG, JPEG, WEBP.");
      e.target.value = "";
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      toast.error("File size exceeds 15MB limit.");
      e.target.value = "";
      return;
    }

    setIsUploadingDoc(true);
    try {
      const formData = new FormData();
      formData.append("file", file);
      const uploadRes = await api.post("/crm/procurement/invoice-orders/upload-document", formData, {
        headers: { "Content-Type": "multipart/form-data" },
      });

      if (uploadRes.data?.url) {
        const attachRes = await api.post(`/crm/procurement/invoice-orders/${selectedIO.id}/documents`, {
          documentType: extraDocType,
          fileName: uploadRes.data.fileName || file.name,
          fileReference: uploadRes.data.url,
          fileSize: uploadRes.data.fileSize || file.size,
          fileType: uploadRes.data.mimeType || file.type || (lowerName.endsWith(".pdf") ? "application/pdf" : "image/jpeg"),
        });

        const newDoc = attachRes.data || {
          id: `${Date.now()}`,
          documentType: extraDocType,
          fileName: file.name,
          fileReference: uploadRes.data.url,
          fileSize: file.size,
          uploadedAt: new Date().toISOString(),
        };

        setSelectedIO((prev: any) =>
          prev
            ? {
                ...prev,
                documents: [newDoc, ...(prev.documents || [])],
                _count: {
                  ...(prev._count || {}),
                  documents: (prev._count?.documents || 0) + 1,
                },
              }
            : prev
        );
        queryClient.invalidateQueries({ queryKey: ["procurement-io-superadmin-verify-queue"] });
        toast.success(`Uploaded & attached "${file.name}"`);
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.error || "Failed to upload document");
    } finally {
      setIsUploadingDoc(false);
      if (extraDocInputRef.current) extraDocInputRef.current.value = "";
    }
  };

  // Verify & Approve Mutation (Releases IO to Inv Verify -> Stock & Inventory update)
  const approveMutation = useMutation({
    mutationFn: async () => {
      if (!selectedIO) throw new Error("No invoice selected");
      return api.post(`/crm/procurement/invoice-orders/${selectedIO.id}/approve`, {
        remarks: approvalRemarks.trim() || undefined,
        pricingBasis,
        paymentMode,
        paymentMethod: paymentMode !== "CREDIT" ? paymentMethod : undefined,
        paidAmount: paymentMode !== "CREDIT" ? Number(paidAmount || 0) : 0,
        paymentReference: paymentMode !== "CREDIT" ? paymentReference.trim() || undefined : undefined,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["procurement-io-superadmin-verify-queue"] });
      queryClient.invalidateQueries({ queryKey: ["procurement-io-pending-inventory"] });
      queryClient.invalidateQueries({ queryKey: ["procurement-io-list"] });
      toast.success(
        `Invoice Order ${selectedIO?.ioNumber} verified & approved! It is now available in Inv Verify for stock & inventory update.`
      );
      setSelectedIO(null);
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.error || err?.message || "Failed to verify & approve invoice");
    },
  });

  // Reject Mutation
  const rejectMutation = useMutation({
    mutationFn: async () => {
      if (!selectedIO) throw new Error("No invoice selected");
      if (!rejectReason.trim()) throw new Error("Rejection reason is required");
      return api.post(`/crm/procurement/invoice-orders/${selectedIO.id}/reject`, {
        reason: rejectReason.trim(),
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["procurement-io-superadmin-verify-queue"] });
      queryClient.invalidateQueries({ queryKey: ["procurement-io-list"] });
      toast.success(`Invoice Order ${selectedIO?.ioNumber} rejected.`);
      setSelectedIO(null);
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.error || err?.message || "Failed to reject invoice");
    },
  });

  if (!isSuperAdmin) {
    return (
      <div className="p-8 max-w-2xl mx-auto text-center space-y-3">
        <div className="w-12 h-12 rounded-2xl bg-[#EAF5FF] border border-[#D8E8FA] flex items-center justify-center text-[#0878F9] mx-auto">
          <AlertCircle className="w-6 h-6" />
        </div>
        <h2 className="text-lg font-bold text-[#0B2148]">Super Admin Access Required</h2>
        <p className="text-xs text-[#526B91]">
          Invoice Verification &amp; Approval is restricted to Super Admin and Ultra Admin accounts.
        </p>
      </div>
    );
  }

  const customsCount = pendingOrders.filter((io) => io.pricingBasis !== "AS_PER_PRICE").length;
  const priceCount = pendingOrders.filter((io) => io.pricingBasis === "AS_PER_PRICE").length;
  const totalPendingValue = pendingOrders.reduce((sum, io) => sum + Number(io.grandTotal || 0), 0);

  return (
    <div className="space-y-5 max-w-[1600px] mx-auto pb-10 p-3 sm:p-5 text-[#0B2148]">
      <PageHeader
        title="Super Admin Verify — Invoice Queue"
        subtitle="Review pending submitted Invoice Orders, edit amounts, upload extra documents, set pricing & payment terms, and verify to release to Inv Verify (which auto-posts stock and freezes the order)."
        breadcrumbs={[
          { label: "Procurement", href: `/${roleSlug}/procurement/invoice-orders` },
          { label: "Invoice Verify" }
        ]}
        actions={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => refetch()}
              disabled={isFetching}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white hover:bg-[#EAF5FF] text-[#0B2148] border border-[#D8E8FA] text-xs font-semibold transition-all cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-[#0878F9] ${isFetching ? "animate-spin" : ""}`} />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={() => router.push(`/${roleSlug}/procurement/invoice-orders/verification`)}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#EAF5FF] hover:bg-[#D8E8FA] text-[#0878F9] border border-[#D8E8FA] text-xs font-bold transition-all cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Go to Inv Verify</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        }
      />

      {/* Summary KPI Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="p-4 rounded-2xl bg-white border border-[#D8E8FA] shadow-2xs">
          <div className="text-[11px] font-semibold text-[#526B91]">Pending Invoice Verification</div>
          <div className="text-2xl font-bold font-mono text-[#0878F9] mt-1">{pendingOrders.length}</div>
          <div className="text-[10px] text-[#526B91] mt-0.5">Awaiting Super Admin approval</div>
        </div>
        <div className="p-4 rounded-2xl bg-white border border-[#D8E8FA] shadow-2xs">
          <div className="text-[11px] font-semibold text-[#526B91]">Pending Valuation Total</div>
          <div className="text-2xl font-bold font-mono text-[#0B2148] mt-1">
            {totalPendingValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
          <div className="text-[10px] text-[#526B91] mt-0.5">Combined invoice value</div>
        </div>
        <div className="p-4 rounded-2xl bg-white border border-[#D8E8FA] shadow-2xs">
          <div className="text-[11px] font-semibold text-[#526B91]">As per Customs</div>
          <div className="text-2xl font-bold font-mono text-[#0B2148] mt-1">{customsCount}</div>
          <div className="text-[10px] text-[#526B91] mt-0.5">Ready for price review</div>
        </div>
        <div className="p-4 rounded-2xl bg-white border border-[#D8E8FA] shadow-2xs">
          <div className="text-[11px] font-semibold text-[#526B91]">As per Price</div>
          <div className="text-2xl font-bold font-mono text-[#0878F9] mt-1">{priceCount}</div>
          <div className="text-[10px] text-[#526B91] mt-0.5">Commercial price finalized</div>
        </div>
      </div>

      {/* Main Queue Container */}
      <div className="bg-white rounded-2xl border border-[#D8E8FA] shadow-2xs overflow-hidden">
        {/* Search Bar */}
        <div className="p-4 bg-[#F8FBFF] border-b border-[#D8E8FA] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="relative w-full sm:w-96">
            <Search className="w-4 h-4 text-[#526B91] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by IO #, Supplier Invoice #, Vendor, or Creator..."
              className="w-full bg-white border border-[#D8E8FA] rounded-xl py-2 pl-9 pr-3 text-xs text-[#0B2148] placeholder:text-[#8A9EB5] focus:outline-none focus:border-[#0878F9]"
            />
          </div>
          <div className="text-xs text-[#526B91]">
            Showing <strong className="text-[#0B2148] font-mono">{filteredOrders.length}</strong> pending invoice order(s)
          </div>
        </div>

        {/* Table */}
        {isLoading ? (
          <div className="py-16 flex flex-col items-center justify-center gap-2 text-[#526B91]">
            <Loader2 className="w-6 h-6 animate-spin text-[#0878F9]" />
            <span className="text-xs font-medium">Loading pending invoice verification queue...</span>
          </div>
        ) : filteredOrders.length === 0 ? (
          <div className="py-16 px-6 text-center space-y-2">
            <div className="w-12 h-12 rounded-2xl bg-[#EAF5FF] border border-[#D8E8FA] flex items-center justify-center text-[#0878F9] mx-auto">
              <FileCheck2 className="w-6 h-6" />
            </div>
            <p className="text-sm font-bold text-[#0B2148]">No Pending Invoice Orders to Verify</p>
            <p className="text-xs text-[#526B91] max-w-md mx-auto">
              All submitted Invoice Orders have been reviewed. Newly submitted orders from Admin or Procurement will appear here automatically.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#F8FBFF] border-b border-[#D8E8FA] text-[#526B91]">
                  <th className="px-4 py-3 font-semibold">IO Number &amp; Supplier Inv</th>
                  <th className="px-4 py-3 font-semibold">Vendor</th>
                  <th className="px-4 py-3 font-semibold">Submitted By</th>
                  <th className="px-4 py-3 font-semibold">Pricing Basis</th>
                  <th className="px-4 py-3 font-semibold text-center">Items / Docs</th>
                  <th className="px-4 py-3 font-semibold text-right">Grand Total</th>
                  <th className="px-4 py-3 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#D8E8FA]">
                {filteredOrders.map((io: any) => (
                  <tr key={io.id} className="hover:bg-[#F8FBFF]/80 transition-colors">
                    <td className="px-4 py-3.5">
                      <div className="font-mono font-bold text-[#0878F9]">{io.ioNumber}</div>
                      <div className="text-[11px] text-[#526B91] font-mono mt-0.5">
                        Inv: {io.supplierInvoiceNumber}
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="font-semibold text-[#0B2148] flex items-center gap-1.5">
                        <Building2 className="w-3.5 h-3.5 text-[#526B91] shrink-0" />
                        <span>{io.vendor?.name || "Unknown Vendor"}</span>
                      </div>
                      <div className="text-[10px] text-[#526B91] flex items-center gap-1 mt-0.5">
                        <Calendar className="w-3 h-3" />
                        <span>{new Date(io.invoiceDate || io.createdAt).toLocaleDateString()}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="font-medium text-[#0B2148]">{io.createdBy?.name || "System"}</div>
                      <span className="inline-block mt-0.5 px-2 py-0.2 rounded-full bg-[#EAF5FF] text-[#0878F9] border border-[#D8E8FA] text-[9px] font-bold">
                        {io.status}
                      </span>
                    </td>
                    <td className="px-4 py-3.5">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-mono font-bold border ${
                          io.pricingBasis === "AS_PER_PRICE"
                            ? "bg-[#0878F9] text-white border-[#0878F9]"
                            : "bg-[#F4F9FF] text-[#0B2148] border-[#D8E8FA]"
                        }`}
                      >
                        {io.pricingBasis === "AS_PER_PRICE" ? "As per Price" : "As per Customs"}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-center">
                      <div className="inline-flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded-md bg-[#F4F9FF] border border-[#D8E8FA] text-[#0B2148] font-mono font-semibold text-[10px]">
                          {io._count?.items ?? io.items?.length ?? 0} items
                        </span>
                        <span className="px-2 py-0.5 rounded-md bg-[#EAF5FF] border border-[#D8E8FA] text-[#0878F9] font-mono font-semibold text-[10px]">
                          {io._count?.documents ?? io.documents?.length ?? 0} docs
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono font-bold text-[#0B2148]">
                      {io.currency} {Number(io.grandTotal || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => router.push(`/${roleSlug}/procurement/invoice-orders/create?edit=${io.id}`)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#F4F9FF] hover:bg-[#EAF5FF] text-[#0B2148] hover:text-[#0878F9] border border-[#D8E8FA] text-[11px] font-semibold transition-colors cursor-pointer"
                          title="Edit Invoice Amounts & Items"
                        >
                          <Edit className="w-3.5 h-3.5" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openWorkbench(io)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#0878F9] hover:bg-[#0667DB] text-white text-[11px] font-bold shadow-2xs transition-colors cursor-pointer"
                        >
                          <FileCheck2 className="w-3.5 h-3.5" />
                          <span>Approve</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* SUPER ADMIN INVOICE VERIFY WORKBENCH MODAL */}
      {selectedIO && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-[#061B3A]/60 backdrop-blur-xs overflow-y-auto">
          <div className="bg-white rounded-2xl border border-[#D8E8FA] shadow-2xl w-full max-w-6xl max-h-[93vh] flex flex-col overflow-hidden my-auto">
            {/* Modal Header */}
            <div className="px-6 py-4 border-b border-[#D8E8FA] flex items-center justify-between bg-white shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-[#EAF5FF] border border-[#D8E8FA] flex items-center justify-center text-[#0878F9]">
                  <FileCheck2 className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-base sm:text-lg font-bold text-[#0B2148]">
                      Verify Invoice Order: {selectedIO.ioNumber}
                    </h3>
                    <span className="px-2 py-0.5 rounded-full bg-[#EAF5FF] text-[#0878F9] border border-[#D8E8FA] text-[10px] font-mono font-bold">
                      Inv: {selectedIO.supplierInvoiceNumber}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold border ${
                        pricingBasis === "AS_PER_PRICE"
                          ? "bg-[#0878F9] text-white border-[#0878F9]"
                          : "bg-[#F4F9FF] text-[#0B2148] border-[#D8E8FA]"
                      }`}
                    >
                      {pricingBasis === "AS_PER_PRICE" ? "As per Price" : "As per Customs"}
                    </span>
                  </div>
                  <p className="text-xs text-[#526B91] mt-0.5">
                    Vendor: <strong className="text-[#0B2148]">{selectedIO.vendor?.name}</strong> • Submitted by{" "}
                    <strong className="text-[#0B2148]">{selectedIO.createdBy?.name}</strong>
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => router.push(`/${roleSlug}/procurement/invoice-orders/create?edit=${selectedIO.id}`)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#EAF5FF] hover:bg-[#D8E8FA] text-[#0878F9] border border-[#D8E8FA] text-xs font-bold transition-colors cursor-pointer"
                >
                  <Edit className="w-3.5 h-3.5" />
                  <span>Edit Invoice &amp; Amounts</span>
                </button>
                <button
                  type="button"
                  onClick={() => router.push(`/${roleSlug}/procurement/invoice-orders/${selectedIO.id}`)}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-[#F4F9FF] hover:bg-[#EAF5FF] text-[#526B91] hover:text-[#0B2148] border border-[#D8E8FA] text-xs font-semibold transition-colors cursor-pointer"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>Full View</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedIO(null)}
                  className="p-2 rounded-xl bg-[#F4F9FF] hover:bg-[#EAF5FF] text-[#526B91] hover:text-[#0B2148] border border-[#D8E8FA] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Modal Body */}
            <div className="flex-1 overflow-y-auto p-5 sm:p-6 bg-[#F4F9FF]/40">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                {/* LEFT COLUMN (7 cols): Line Items + Attached & Extra Document Upload */}
                <div className="lg:col-span-7 space-y-4">
                  {/* Line Items Table */}
                  <div className="bg-white rounded-2xl border border-[#D8E8FA] overflow-hidden shadow-2xs">
                    <div className="px-4 py-3 border-b border-[#D8E8FA] flex items-center justify-between bg-[#F8FBFF]">
                      <span className="text-xs font-bold uppercase tracking-wider text-[#0B2148] flex items-center gap-1.5">
                        <Package className="w-4 h-4 text-[#0878F9]" />
                        Invoice Line Items ({selectedIO.items?.length || 0})
                      </span>
                      <span className="text-xs font-mono font-bold text-[#0878F9]">
                        Grand Total: {selectedIO.currency}{" "}
                        {Number(selectedIO.grandTotal || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-[#D8E8FA] text-[10px] uppercase text-[#526B91] bg-white">
                            <th className="px-3.5 py-2.5 font-bold">Item / Part</th>
                            <th className="px-3 py-2.5 font-bold text-center">Qty</th>
                            <th className="px-3 py-2.5 font-bold text-right">Unit Price</th>
                            <th className="px-3 py-2.5 font-bold text-right">Tax</th>
                            <th className="px-3.5 py-2.5 font-bold text-right">Line Total</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#D8E8FA]/60">
                          {(selectedIO.items || []).map((item: any) => (
                            <tr key={item.id}>
                              <td className="px-3.5 py-2.5">
                                <div className="font-semibold text-[#0B2148]">{item.description}</div>
                                {(item.product?.partNumber || item.material?.sku) && (
                                  <div className="text-[10px] font-mono text-[#526B91]">
                                    {item.product?.partNumber || item.material?.sku}
                                  </div>
                                )}
                              </td>
                              <td className="px-3 py-2.5 text-center font-mono font-bold text-[#0B2148]">
                                {item.invoiceQuantity} {item.unit || "PCS"}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono text-[#0B2148]">
                                {Number(item.unitPrice || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono text-[#526B91]">
                                {Number(item.taxRate || 0)}%
                              </td>
                              <td className="px-3.5 py-2.5 text-right font-mono font-bold text-[#0878F9]">
                                {Number(item.lineTotal || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Attached Documents & Upload Extra Documents */}
                  <div className="bg-white rounded-2xl border border-[#D8E8FA] p-4 sm:p-5 space-y-3.5 shadow-2xs">
                    <div className="flex items-center justify-between pb-2 border-b border-[#D8E8FA]">
                      <h4 className="text-xs font-bold uppercase tracking-wider text-[#0B2148] flex items-center gap-1.5">
                        <Paperclip className="w-4 h-4 text-[#0878F9]" />
                        Attached Invoices &amp; Extra Documents ({selectedIO.documents?.length || 0})
                      </h4>
                      <span className="text-[10px] font-semibold text-[#526B91]">PDF, JPG, PNG, WEBP (Max 15MB)</span>
                    </div>

                    {/* Upload Extra Document Controls */}
                    <div className="p-3 rounded-xl bg-[#F4F9FF] border border-[#D8E8FA] flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                      <select
                        value={extraDocType}
                        onChange={(e) => setExtraDocType(e.target.value)}
                        className="flex-1 bg-white border border-[#D8E8FA] rounded-xl px-3 py-2 text-xs font-semibold text-[#0B2148] focus:outline-none focus:border-[#0878F9] cursor-pointer"
                      >
                        {DOCUMENT_TYPE_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      <input
                        ref={extraDocInputRef}
                        type="file"
                        accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/jpeg,image/png,image/webp"
                        onChange={handleExtraDocUpload}
                        className="hidden"
                      />
                      <button
                        type="button"
                        disabled={isUploadingDoc}
                        onClick={() => extraDocInputRef.current?.click()}
                        className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-[#0878F9] hover:bg-[#0667DB] text-white text-xs font-bold shadow-2xs transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                      >
                        {isUploadingDoc ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Upload className="w-3.5 h-3.5" />
                        )}
                        <span>{isUploadingDoc ? "Uploading..." : "Upload Extra Document"}</span>
                      </button>
                    </div>

                    {/* Documents List */}
                    {(selectedIO.documents || []).length > 0 ? (
                      <div className="space-y-2">
                        {selectedIO.documents.map((doc: any, idx: number) => (
                          <div
                            key={doc.id || idx}
                            className="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-[#F8FBFF] border border-[#D8E8FA]"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <div className="w-8 h-8 rounded-lg bg-[#EAF5FF] border border-[#D8E8FA] flex items-center justify-center text-[#0878F9] shrink-0">
                                <FileText className="w-4 h-4" />
                              </div>
                              <div className="min-w-0">
                                <p className="text-xs font-bold text-[#0B2148] truncate">{doc.fileName}</p>
                                <p className="text-[10px] text-[#526B91]">
                                  {(doc.documentType || "DOCUMENT").replace(/_/g, " ")}
                                  {doc.uploadedBy?.name ? ` • By ${doc.uploadedBy.name}` : ""}
                                </p>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  const url = await resolveMediaUrl(doc.fileReference);
                                  if (url) window.open(url, "_blank", "noopener,noreferrer");
                                } catch {
                                  toast.error("Failed to open document");
                                }
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white hover:bg-[#EAF5FF] text-[#0878F9] border border-[#D8E8FA] text-[11px] font-semibold shrink-0 cursor-pointer"
                            >
                              <ExternalLink className="w-3 h-3" />
                              <span>View</span>
                            </button>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-[#526B91] italic text-center py-3">
                        No documents attached yet. Use &quot;Upload Extra Document&quot; above to attach supplier invoices or customs bills.
                      </p>
                    )}
                  </div>
                </div>

                {/* RIGHT COLUMN (5 cols): Pricing Basis, Payment Terms & Verify/Approve */}
                <div className="lg:col-span-5 space-y-4">
                  {/* Pricing Basis Card */}
                  <div className="bg-white rounded-2xl border border-[#D8E8FA] p-4 sm:p-5 space-y-3 shadow-2xs">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-[#0B2148]">
                      1. Invoice Pricing Basis
                    </h4>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setPricingBasis("AS_PER_CUSTOMS")}
                        className={`py-2.5 px-3 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                          pricingBasis === "AS_PER_CUSTOMS"
                            ? "bg-[#EAF5FF] text-[#0878F9] border-[#0878F9] ring-1 ring-[#0878F9]/20"
                            : "bg-[#F8FBFF] text-[#526B91] border-[#D8E8FA] hover:bg-white"
                        }`}
                      >
                        As per Customs
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (pricingBasis !== "AS_PER_PRICE") {
                            setIsConfirmAsPerPriceOpen(true);
                          }
                        }}
                        className={`py-2.5 px-3 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                          pricingBasis === "AS_PER_PRICE"
                            ? "bg-[#0878F9] text-white border-[#0878F9] shadow-xs"
                            : "bg-[#F8FBFF] text-[#526B91] border-[#D8E8FA] hover:bg-white"
                        }`}
                      >
                        As per Price
                      </button>
                    </div>
                  </div>

                  {/* Payment Terms & Settlement Card */}
                  <div className="bg-white rounded-2xl border border-[#D8E8FA] p-4 sm:p-5 space-y-3 shadow-2xs">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-[#0B2148] flex items-center gap-1.5">
                      <CreditCard className="w-4 h-4 text-[#0878F9]" />
                      2. Payment Terms &amp; Settlement
                    </h4>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(["CREDIT", "PAID", "PARTIALLY_PAID"] as const).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => {
                            setPaymentMode(mode);
                            if (mode === "PAID") setPaidAmount(Number(selectedIO.grandTotal || 0));
                            else if (mode === "CREDIT") setPaidAmount(0);
                          }}
                          className={`py-2 px-2 rounded-xl text-[11px] font-bold border transition-all cursor-pointer ${
                            paymentMode === mode
                              ? "bg-[#0878F9] text-white border-[#0878F9]"
                              : "bg-[#F8FBFF] text-[#526B91] border-[#D8E8FA] hover:bg-white"
                          }`}
                        >
                          {mode === "CREDIT" ? "Credit" : mode === "PAID" ? "Full Paid" : "Partial"}
                        </button>
                      ))}
                    </div>

                    {paymentMode !== "CREDIT" && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                        <div>
                          <label className="block text-[10px] font-bold text-[#526B91] uppercase mb-1">
                            Payment Method
                          </label>
                          <select
                            value={paymentMethod}
                            onChange={(e) => setPaymentMethod(e.target.value)}
                            className="w-full text-xs bg-[#F8FBFF] border border-[#D8E8FA] rounded-xl px-2.5 py-2 font-semibold text-[#0B2148]"
                          >
                            <option value="BANK_TRANSFER">Bank Transfer</option>
                            <option value="UPI">UPI</option>
                            <option value="CASH">Cash</option>
                            <option value="CHEQUE">Cheque</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold text-[#526B91] uppercase mb-1">
                            Paid Amount ({selectedIO.currency})
                          </label>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={paidAmount}
                            onChange={(e) => setPaidAmount(parseFloat(e.target.value) || 0)}
                            className="w-full text-xs bg-[#F8FBFF] border border-[#D8E8FA] rounded-xl px-2.5 py-2 font-mono font-bold text-[#0B2148]"
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-[10px] font-bold text-[#526B91] uppercase mb-1">
                            UTR / Transaction Reference
                          </label>
                          <input
                            type="text"
                            value={paymentReference}
                            onChange={(e) => setPaymentReference(e.target.value)}
                            placeholder="e.g. UTR99441188"
                            className="w-full text-xs bg-[#F8FBFF] border border-[#D8E8FA] rounded-xl px-2.5 py-2 font-mono text-[#0B2148]"
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Remarks & Release to Inventory Verification */}
                  <div className="bg-white rounded-2xl border border-[#D8E8FA] p-4 sm:p-5 space-y-3 shadow-2xs">
                    <label className="block text-xs font-bold uppercase tracking-wider text-[#0B2148]">
                      3. Verification &amp; Approval Notes
                    </label>
                    <textarea
                      rows={2}
                      value={approvalRemarks}
                      onChange={(e) => setApprovalRemarks(e.target.value)}
                      placeholder="Optional Super Admin verification notes..."
                      className="w-full bg-[#F8FBFF] border border-[#D8E8FA] rounded-xl px-3 py-2 text-xs text-[#0B2148] focus:outline-none focus:border-[#0878F9] resize-none"
                    />
                    <div className="p-3 rounded-xl bg-[#EAF5FF]/60 border border-[#D8E8FA] text-[11px] text-[#0B2148]">
                      After <strong>Super Admin Verify</strong>, this invoice moves to{" "}
                      <strong className="text-[#0878F9]">Inv Verify</strong>. Once Inv Verify is completed, stock is automatically updated in Inventory and the invoice is <strong>permanently frozen</strong> (no further edits).
                    </div>

                    {isRejectBoxOpen && (
                      <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 space-y-2">
                        <label className="block text-[11px] font-bold text-rose-700">Rejection Reason *</label>
                        <textarea
                          rows={2}
                          value={rejectReason}
                          onChange={(e) => setRejectReason(e.target.value)}
                          placeholder="State reason for rejecting this invoice..."
                          className="w-full bg-white border border-rose-200 rounded-lg px-2.5 py-1.5 text-xs text-[#0B2148]"
                        />
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setIsRejectBoxOpen(false)}
                            className="px-3 py-1.5 rounded-lg text-xs text-[#526B91] bg-white border border-[#D8E8FA] cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={rejectMutation.isPending}
                            onClick={() => rejectMutation.mutate()}
                            className="px-3 py-1.5 rounded-lg text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 cursor-pointer disabled:opacity-50"
                          >
                            {rejectMutation.isPending ? "Rejecting..." : "Confirm Reject"}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Modal Sticky Footer */}
            <div className="px-6 py-4 border-t border-[#D8E8FA] bg-white flex items-center justify-between gap-3 shrink-0">
              <button
                type="button"
                onClick={() => setIsRejectBoxOpen((v) => !v)}
                className="px-4 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-semibold transition-colors cursor-pointer"
              >
                Reject Invoice
              </button>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setSelectedIO(null)}
                  className="px-4 py-2 rounded-xl bg-[#F4F9FF] hover:bg-[#EAF5FF] text-[#526B91] hover:text-[#0B2148] border border-[#D8E8FA] text-xs font-semibold cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  disabled={approveMutation.isPending || isUploadingDoc}
                  onClick={() => approveMutation.mutate()}
                  className="inline-flex items-center gap-1.5 px-6 py-2.5 rounded-xl bg-[#0878F9] hover:bg-[#0667DB] text-white text-xs font-bold shadow-xs transition-all cursor-pointer disabled:opacity-50"
                >
                  {approveMutation.isPending ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Check className="w-4 h-4" />
                  )}
                  <span>{approveMutation.isPending ? "Verifying..." : "Super Admin Verify → Release to Inv Verify"}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Popup when switching to "As per Price" */}
      {isConfirmAsPerPriceOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-[#061B3A]/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl border border-[#D8E8FA] shadow-2xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#EAF5FF] border border-[#D8E8FA] flex items-center justify-center text-[#0878F9] shrink-0">
                <AlertCircle className="w-5 h-5" />
              </div>
              <div>
                <h4 className="text-sm font-bold text-[#0B2148]">
                  Confirm Switch to &quot;As per Price&quot;?
                </h4>
                <p className="text-xs text-[#526B91] mt-1 leading-relaxed">
                  Are you sure you want to change Invoice Order{" "}
                  <strong className="text-[#0B2148]">{selectedIO?.ioNumber}</strong> from{" "}
                  <strong className="text-[#0B2148]">As per Customs</strong> to{" "}
                  <strong className="text-[#0878F9]">As per Price</strong>?
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#D8E8FA]">
              <button
                type="button"
                onClick={() => setIsConfirmAsPerPriceOpen(false)}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-[#526B91] bg-[#F4F9FF] hover:bg-[#EAF5FF] border border-[#D8E8FA] cursor-pointer"
              >
                No, Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  setPricingBasis("AS_PER_PRICE");
                  setIsConfirmAsPerPriceOpen(false);
                  toast.success('Pricing Basis changed to "As per Price"');
                }}
                className="px-4 py-2 rounded-xl text-xs font-bold text-white bg-[#0878F9] hover:bg-[#0667DB] cursor-pointer shadow-xs"
              >
                Yes, Change to As per Price
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
