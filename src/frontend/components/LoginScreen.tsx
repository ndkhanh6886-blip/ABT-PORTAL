"use client";

import React, { useState } from "react";
import { useAuth } from "@/frontend/contexts/AuthContext";
import { useTheme } from "@/frontend/contexts/ThemeContext";
import { 
  Lock, 
  User as UserIcon, 
  Eye, 
  EyeOff, 
  ArrowRight, 
  ShieldCheck, 
  CheckCircle2, 
  AlertCircle, 
  Sun, 
  Moon,
  Layers,
  KeyRound,
  Package,
  HeartPulse
} from "lucide-react";
import CustomerPortalView from "./CustomerPortalView";

export const LoginScreen: React.FC = () => {
  const { login } = useAuth();
  const { theme, toggleTheme } = useTheme();

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [successMsg, setSuccessMsg] = useState("");
  const [portalMode, setPortalMode] = useState<"staff" | "customer">("staff");
  const [forgotOpen, setForgotOpen] = useState(false);
  const [forgotAccount, setForgotAccount] = useState("");
  const [forgotNote, setForgotNote] = useState("");
  const [forgotLoading, setForgotLoading] = useState(false);
  const [forgotResult, setForgotResult] = useState<{ ok: boolean; text: string } | null>(null);

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const acc = (forgotAccount || username).trim();
    if (!acc) {
      setForgotResult({ ok: false, text: "Vui lòng nhập Tên đăng nhập (Mã nhân viên) hoặc Email cần hỗ trợ." });
      return;
    }
    setForgotLoading(true);
    setForgotResult(null);
    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "forgot_password", username: acc, note: forgotNote.trim() }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.success) {
        setForgotResult({
          ok: true,
          text: json.message || "Đã gửi yêu cầu cấp lại mật khẩu tới Quản trị viên hệ thống.",
        });
      } else {
        setForgotResult({
          ok: false,
          text: json.error || "Không thể gửi yêu cầu lúc này. Vui lòng liên hệ trực tiếp Quản trị viên.",
        });
      }
    } catch {
      setForgotResult({ ok: false, text: "Lỗi kết nối máy chủ. Vui lòng thử lại." });
    } finally {
      setForgotLoading(false);
    }
  };

  if (portalMode === "customer") {
    return <CustomerPortalView onBackToStaffLogin={() => setPortalMode("staff")} />;
  }

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const domUser = (form.elements.namedItem("username") as HTMLInputElement | null)?.value || "";
    const domPass = (form.elements.namedItem("password") as HTMLInputElement | null)?.value || "";
    const resolvedUser = (username || domUser).trim();
    const resolvedPass = password || domPass;
    if (!resolvedUser || !resolvedPass.trim()) {
      setErrorMsg("Vui lòng nhập tên đăng nhập và mật khẩu");
      return;
    }

    setLoading(true);
    setErrorMsg("");
    setSuccessMsg("");

    try {
      const res = await login(resolvedUser, resolvedPass);
      if (res.success) {
        setSuccessMsg("Đăng nhập thành công! Đang chuyển hướng...");
      } else {
        setErrorMsg(res.error || "Tên đăng nhập hoặc mật khẩu không chính xác.");
      }
    } catch (err: any) {
      setErrorMsg(err.message || "Lỗi kết nối máy chủ. Vui lòng thử lại sau.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen w-full flex flex-col justify-between bg-slate-900 text-slate-100 relative overflow-hidden selection:bg-orange-500 selection:text-white">
      {/* Dynamic Background Effects */}
      <div className="absolute inset-0 bg-radial from-orange-500/10 via-transparent to-transparent pointer-events-none -top-40 -left-40 w-[800px] h-[800px] rounded-full blur-3xl opacity-50" />
      <div className="absolute inset-0 bg-radial from-indigo-500/10 via-transparent to-transparent pointer-events-none -bottom-40 -right-40 w-[800px] h-[800px] rounded-full blur-3xl opacity-50" />
      <div className="absolute inset-0 bg-[linear-gradient(to_right,#1e293b15_1px,transparent_1px),linear-gradient(to_bottom,#1e293b15_1px,transparent_1px)] bg-[size:4rem_4rem] [mask-image:radial-gradient(ellipse_60%_50%_at_50%_50%,#000_70%,transparent_100%)] pointer-events-none" />

      {/* Top Navigation Bar */}
      <header className="relative z-10 w-full px-4 sm:px-6 py-3 sm:py-4 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-950/60 backdrop-blur-md">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 shrink-0 rounded-xl bg-white flex items-center justify-center shadow-lg ring-2 ring-orange-400/30 overflow-hidden">
            <img src="/icon.png" alt="ABT" className="w-9 h-9 object-contain" />
          </div>
          <div className="hidden sm:block">
            <div className="flex items-center gap-2">
              <span className="font-extrabold text-base tracking-tight text-white font-mono">ABT PORTAL</span>
              <span className="hidden sm:inline text-[11px] font-bold px-2 py-0.5 rounded-full bg-orange-500/20 text-orange-400 border border-orange-500/30">
                Y Sinh ABT
              </span>
            </div>
            <p className="hidden sm:block text-[11px] text-slate-400 text-left">Công ty TNHH Giải pháp Y sinh ABT</p>
          </div>
        </div>

        <div className="flex items-center gap-2 sm:gap-3">
          {/* Dual Portal Switcher */}
          <div role="group" aria-label="Chọn cổng đăng nhập" className="flex items-center p-1 bg-slate-900 border border-slate-800 rounded-xl">
            <button
              type="button"
              onClick={() => setPortalMode("staff")}
              aria-pressed="true"
              className="px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-bold transition-all bg-orange-600 text-white shadow-sm flex items-center gap-1.5 cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span className="sm:hidden">Nội bộ</span>
              <span className="hidden sm:inline">Cổng Nội Bộ ABT</span>
            </button>
            <button
              type="button"
              onClick={() => setPortalMode("customer")}
              aria-pressed="false"
              className="px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-bold transition-all text-teal-400 hover:text-white hover:bg-teal-600/20 flex items-center gap-1.5 cursor-pointer"
            >
              <HeartPulse className="w-3.5 h-3.5 text-rose-400" />
              <span className="sm:hidden">Khách hàng</span>
              <span className="hidden sm:inline">Cổng Khách Hàng (Client Hub)</span>
            </button>
          </div>

          <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 rounded-full bg-slate-900/80 border border-slate-800 text-[11px] text-emerald-400 font-mono">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            Kết Nối Bảo Mật TLS
          </div>
          <button
            onClick={toggleTheme}
            className="p-2 rounded-xl bg-slate-800/80 hover:bg-slate-700/80 text-slate-300 border border-slate-700/60 transition-all cursor-pointer"
            title="Đổi nền sáng/tối"
            aria-label={theme === "dark" ? "Chuyển sang nền sáng" : "Chuyển sang nền tối"}
          >
            {theme === "dark" ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4 text-slate-300" />}
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="relative z-10 flex-1 flex items-center justify-center px-4 py-6 sm:py-8">
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
          
          {/* Left Hero Column */}
          <div className="login-hero-col lg:col-span-5 space-y-6 text-left">
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-orange-500/10 border border-orange-500/20 text-orange-400 text-xs font-semibold">
              <ShieldCheck className="w-4 h-4 text-orange-400" />
              <span>Cổng Đăng Nhập Xác Thực Tập Trung</span>
            </div>

            <div className="space-y-3">
              <h1 className="text-3xl sm:text-4xl font-black tracking-tight text-white leading-tight">
                Quản Trị Vận Hành <br />
                <span className="bg-gradient-to-r from-orange-400 via-amber-300 to-yellow-400 bg-clip-text text-transparent">
                  Thông Suốt &amp; Chuẩn Xác
                </span>
              </h1>
              <p className="text-sm text-slate-400 leading-relaxed">
                Tích hợp toàn diện các phân hệ: Điều Hành Công Việc, Kinh Doanh Thương Mại, Quản Lý Kho &amp; Giám Sát Chuỗi Lạnh, Phòng Application, Cung Ứng và Kế Toán Xuất Hóa Đơn.
              </p>
            </div>

            {/* Feature Highlights */}
            <div className="space-y-3 pt-2">
              <div className="flex items-center gap-3 p-3 rounded-xl bg-slate-950/40 border border-slate-800/80">
                <div className="p-2 rounded-lg bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                  <CheckCircle2 className="w-4 h-4" />
                </div>
                <div>
                  <div className="text-xs font-bold text-slate-200">Cơ Sở Dữ Liệu Doanh Nghiệp Chuẩn ACID</div>
                  <div className="text-[11px] text-slate-400">Lưu trữ tập trung, cam kết không ghi đè và chống mất mát dữ liệu</div>
                </div>
              </div>

              <div className="flex items-center gap-3 p-3 rounded-xl bg-slate-950/40 border border-slate-800/80">
                <div className="p-2 rounded-lg bg-orange-500/10 text-orange-400 border border-orange-500/20">
                  <Layers className="w-4 h-4" />
                </div>
                <div>
                  <div className="text-xs font-bold text-slate-200">Phân Quyền Vai Trò Độc Lập (RBAC)</div>
                  <div className="text-[11px] text-slate-400">Tự động điều hướng và hiển thị giao diện theo đúng thẩm quyền tài khoản</div>
                </div>
              </div>
            </div>
          </div>

          {/* Right Column: Login Card & Quick Select */}
          <div className="login-form-col lg:col-span-7 space-y-6">
            {/* Login Box */}
            <div className="bg-slate-950/80 backdrop-blur-xl border border-slate-800 rounded-3xl p-6 sm:p-8 shadow-2xl shadow-black/60 relative">
              <div className="flex items-center justify-between pb-5 border-b border-slate-800/80">
                <div className="text-left">
                  <h2 className="text-xl font-bold text-white tracking-tight flex items-center gap-2">
                    <KeyRound className="w-5 h-5 text-orange-500" />
                    Đăng Nhập Tài Khoản
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">Nhập thông tin xác thực để truy cập hệ thống</p>
                </div>
                <div className="w-8 h-8 rounded-full bg-slate-900 border border-slate-800 flex items-center justify-center text-slate-400">
                  <Lock className="w-4 h-4" />
                </div>
              </div>

              {/* Alerts */}
              {errorMsg && (
                <div className="mt-4 p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-400 text-xs flex items-center gap-2 text-left">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}

              {successMsg && (
                <div className="mt-4 p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-xs flex items-center gap-2 text-left">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{successMsg}</span>
                </div>
              )}

              {/* Form */}
              <form onSubmit={handleSubmit} className="mt-5 space-y-4">
                <div className="space-y-1.5 text-left">
                  <label className="text-xs font-bold text-slate-300">Tên Đăng Nhập hoặc Email</label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-500">
                      <UserIcon className="w-4 h-4" />
                    </div>
                    <input
                      type="text"
                      name="username"
                      autoComplete="username"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="admin, sales_head, hoặc email..."
                      className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 placeholder-slate-500 text-base sm:text-sm focus:outline-hidden focus:border-orange-500 focus:ring-1 focus:ring-orange-500 transition-all"
                      required
                    />
                  </div>
                </div>

                <div className="space-y-1.5 text-left">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-slate-300">Mật Khẩu</label>
                    <button
                      type="button"
                      onClick={() => {
                        setForgotAccount(username.trim());
                        setForgotResult(null);
                        setForgotOpen(true);
                      }}
                      className="text-[11px] text-slate-400 hover:text-orange-400 underline-offset-2 hover:underline cursor-pointer"
                    >
                      Quên mật khẩu?
                    </button>
                  </div>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-500">
                      <Lock className="w-4 h-4" />
                    </div>
                    <input
                      type={showPassword ? "text" : "password"}
                      name="password"
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••"
                      className="w-full pl-10 pr-10 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 placeholder-slate-500 text-base sm:text-sm focus:outline-hidden focus:border-orange-500 focus:ring-1 focus:ring-orange-500 transition-all font-mono"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-slate-500 hover:text-slate-300 cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-1">
                  <label className="flex items-center gap-2 cursor-pointer text-xs text-slate-400">
                    <input
                      type="checkbox"
                      checked={rememberMe}
                      onChange={(e) => setRememberMe(e.target.checked)}
                      className="rounded bg-slate-900 border-slate-700 text-orange-500 focus:ring-orange-500 w-3.5 h-3.5"
                    />
                    <span>Duy trì đăng nhập trên thiết bị này</span>
                  </label>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-orange-600 to-orange-800 hover:from-orange-500 hover:to-orange-700 text-white font-bold text-xs shadow-lg shadow-orange-600/30 flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-50"
                >
                  {loading ? (
                    <span className="inline-block w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  ) : (
                    <>
                      <span>ĐĂNG NHẬP VÀO HỆ THỐNG</span>
                      <ArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>
              </form>

              {/* Customer Portal Entry Banner */}
              <div className="mt-5 pt-4 border-t border-slate-800/80">
                <button
                  type="button"
                  onClick={() => setPortalMode("customer")}
                  className="w-full p-3 rounded-2xl bg-gradient-to-r from-teal-950/60 to-slate-900 hover:from-teal-900/60 hover:to-slate-850 border border-teal-800/50 hover:border-teal-500/80 text-left transition-all cursor-pointer group shadow-lg shadow-teal-950/20"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className="p-2.5 rounded-xl bg-teal-500/10 text-teal-400 border border-teal-500/20 group-hover:scale-105 transition-transform">
                        <HeartPulse className="w-5 h-5 text-rose-400" />
                      </div>
                      <div>
                        <div className="text-xs font-bold text-white group-hover:text-teal-300 transition-colors flex items-center gap-1.5">
                          <span>Dành Cho Khách Hàng Y Tế &amp; Bệnh Viện</span>
                          <span className="text-[11px] px-2 py-0.5 rounded-full bg-teal-500/20 text-teal-300 font-mono font-bold">Client Hub</span>
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          Tra cứu đơn hàng, Góp ý CSAT/NPS &amp; Báo cáo sự cố Lô chuẩn ISO 13485
                        </div>
                      </div>
                    </div>
                    <ArrowRight className="w-4 h-4 text-teal-400 group-hover:translate-x-1 transition-transform shrink-0" />
                  </div>
                </button>
              </div>
            </div>

          </div>

        </div>
      </main>

      {/* Forgot Password Modal */}
      {forgotOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4">
          <div className="w-full max-w-md rounded-2xl bg-slate-900 border border-slate-700 p-6 shadow-2xl text-left space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <KeyRound className="w-5 h-5 text-orange-500" />
                <h3 className="text-sm font-bold text-white">Yêu Cầu Cấp Lại Mật Khẩu</h3>
              </div>
              <button
                type="button"
                onClick={() => setForgotOpen(false)}
                className="text-slate-400 hover:text-white text-xs font-bold px-2 py-1 rounded-lg bg-slate-800 cursor-pointer"
              >
                Đóng ✕
              </button>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">
              Để đảm bảo an toàn bảo mật dữ liệu nội bộ, yêu cầu đặt lại mật khẩu sẽ được gửi trực tiếp tới{" "}
              <strong className="text-orange-400">Quản trị viên hệ thống / Phòng IT</strong> để xác minh và cấp lại mật khẩu mới.
            </p>

            {forgotResult && (
              <div
                className={`p-3 rounded-xl border text-xs flex items-start gap-2 ${
                  forgotResult.ok
                    ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
                    : "bg-rose-500/10 border-rose-500/30 text-rose-300"
                }`}
              >
                {forgotResult.ok ? <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" /> : <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />}
                <span>{forgotResult.text}</span>
              </div>
            )}

            <form onSubmit={handleForgotSubmit} className="space-y-3">
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-300">Mã Nhân Viên / Tên Đăng Nhập hoặc Email *</label>
                <input
                  type="text"
                  value={forgotAccount}
                  onChange={(e) => setForgotAccount(e.target.value)}
                  placeholder="VD: NV-ABT-015, sales_head hoặc email công ty..."
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 placeholder-slate-500 text-xs focus:outline-hidden focus:border-orange-500"
                  required
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-300">Số điện thoại / Zalo hoặc Ghi chú xác minh</label>
                <input
                  type="text"
                  value={forgotNote}
                  onChange={(e) => setForgotNote(e.target.value)}
                  placeholder="VD: SĐT/Zalo nhận mật khẩu mới hoặc phòng ban..."
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 placeholder-slate-500 text-xs focus:outline-hidden focus:border-orange-500"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setForgotOpen(false)}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={forgotLoading}
                  className="px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-500 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  {forgotLoading ? "Đang gửi..." : "Gửi yêu cầu cấp lại mật khẩu"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Footer */}
      <footer className="relative z-10 w-full py-4 px-6 text-center text-xs text-slate-500 border-t border-slate-800/80 bg-slate-950/40">
        ABT PORTAL v2.0 • Hệ Thống Điều Hành &amp; Quản Trị Phân Phối Sinh Phẩm Y Tế • PostgreSQL 18
      </footer>
    </div>
  );
};
