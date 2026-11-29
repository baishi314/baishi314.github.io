import 'katex/dist/katex.min.css';
import type { Metadata } from "next";
import "./globals.css";

// 字体变量（使用系统字体栈，避免构建时联网下载）
const fontVars = {
  geistSans: { variable: "font-sans" },
  geistMono: { variable: "font-mono" },
  notoSerif: { variable: "font-serif" },
};
void fontVars;
import { ThemeProvider } from "../components/ThemeProvider";
import BackgroundEffects from "../components/BackgroundEffects";
import { MusicProvider } from "../components/MusicProvider";
import FloatingPlayer from "../components/FloatingPlayer";
import { siteConfig } from "../siteConfig";
import { withBase } from "../lib/asset";
import ClickEffect from "../components/ClickEffect";
import BackgroundSlider from "../components/BackgroundSlider";
import GlobalToolbox from "../components/GlobalToolbox";
import SplashScreen from "../components/SplashScreen";
import CyberCat from '../components/CyberCat';
import DanmakuBackground from '../components/DanmakuBackground';

import MobileBackButton from '../components/MobileBackButton';



export const metadata: Metadata = {
  title: siteConfig.title,
  description: siteConfig.bio,
  icons: {
    icon: withBase(siteConfig.faviconUrl),
    apple: withBase(siteConfig.faviconUrl),
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN" className="h-full antialiased" suppressHydrationWarning>
      <head>
        <style
          suppressHydrationWarning
          dangerouslySetInnerHTML={{
            __html: `
              #app-mount-root { opacity: 0; visibility: hidden; pointer-events: none; }
              html.splash-seen #app-mount-root { opacity: 1 !important; visibility: visible !important; pointer-events: auto !important; }
            `
          }}
        />
        <script
          suppressHydrationWarning
          dangerouslySetInnerHTML={{
            __html: `
              try {
                if (sessionStorage.getItem('hasSeenSplash') === 'true') {
                  document.documentElement.classList.add('splash-seen');
                }
              } catch (e) {}
            `
          }}
        />
      </head>

      <body className="w-screen overflow-x-hidden min-h-full flex flex-col relative transition-colors duration-1000 bg-slate-50 dark:bg-slate-950 font-serif">
        <ThemeProvider>

          <SplashScreen />

          <MusicProvider>
            <div id="app-mount-root" className="flex-1 flex flex-col transition-opacity duration-1000">
              <div className="fixed inset-0 z-[-1] pointer-events-none overflow-hidden">
                {!siteConfig.useGradient && <BackgroundSlider />}
                <div className="absolute inset-0 z-[-9] bg-white/30 dark:bg-slate-900/40 backdrop-blur-md transition-colors duration-1000"></div>

                <div
                  className="absolute inset-0 z-[-8] opacity-60 dark:opacity-20 mix-blend-color transition-opacity duration-1000 transform-gpu"
                  style={{
                    background: `linear-gradient(-45deg, ${siteConfig.themeColors.join(', ')})`,
                    backgroundSize: '400% 400%',
                    animation: 'gradientMove 15s ease infinite' // 🌟 全端保留渐变流动
                  }}
                ></div>

                {/* 👇 🌟 优化：手机端去掉了 mix-blend-overlay，但保留了 blur 模糊光晕，确保视觉不打折 */}
                <div className="absolute top-[-10%] left-[-10%] w-[40%] h-[40%] bg-white/40 dark:bg-indigo-900/20 blur-[100px] rounded-full z-[-7] md:mix-blend-overlay"></div>
                <div className="absolute bottom-[-10%] right-[-10%] w-[40%] h-[40%] bg-indigo-400/30 dark:bg-purple-900/30 blur-[100px] rounded-full z-[-7] md:mix-blend-overlay"></div>

                {/* 隐藏手机端高负载粒子特效 */}
                <div className="hidden md:block absolute inset-0 w-full h-full">
                  <BackgroundEffects />
                </div>
              </div>

              {/* 隐藏手机端弹幕 */}
              <div className="hidden md:block">
                <DanmakuBackground />
              </div>

              <div className="relative z-10 flex-1 flex flex-col">
                {children}
                <footer className="site-content-notice mx-auto w-full max-w-3xl px-4 pb-6 pt-3 text-center text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                  <details>
                    <summary className="cursor-pointer">全站 AI 内容与使用声明</summary>
                    <div className="mt-2 space-y-2 text-left">
                      <p><strong>适用范围：</strong>本声明适用于本站首页、各主题页面、文章、资源导航、演示工具、代码、脚本、下载文件及外部链接。具体项目另有许可证、使用条款或隐私说明的，请一并查阅。</p>
                      <p><strong>AI 生成与人工审查：</strong>本站使用 AI 收集、整理和生成内容，网页通过自动化流程构建和部署。全站内容均未经过逐条人工复核或专业审查；自动检查不等于事实核验。本站不保证信息的准确性、完整性或时效性。引用的第三方资料以原始来源为准。</p>
                      <p><strong>内容用途与准确性：</strong>内容仅供学习、研究、教学参考和交流，不是官方通知、专业意见或购买建议。AI 可能误读资料、引用过时信息或生成事实错误。本站不保证内容的准确性、完整性、时效性、可用性或对特定用途的适用性；涉及政策、校园安排、软件版本或服务规则，请核对原发布方的最新说明。</p>
                      <p><strong>第三方网站与服务：</strong>外部网站及服务由各自运营方管理。收录名称、引用资料或列出链接不构成推荐、背书或担保，也不表示存在合作、授权或隶属关系。本站不运营或销售所列第三方服务；访问资格、收费、数据处理和售后以各自运营方的说明为准。校方学术通道与商业代理服务相互独立。</p>
                      <p><strong>工具、代码与下载：</strong>示例和下载可能仅适用于特定版本、设备和环境。运行前请核对来源、权限、版本和许可证；涉及重要账号、数据或系统设置时，请先备份，并在不影响重要业务的环境中验证。除项目另有明确承诺外，本站不保证兼容性、持续可用性或运行结果。</p>
                      <p><strong>版权与许可：</strong>原创材料按页面或项目标注的许可使用；第三方文字、图片、代码、商标及其他材料的权利归相应权利人。AI 整理、引用或改写不改变原有权利归属，本站的收录也不授予转载、修改、再分发或商业使用许可。</p>
                      <p><strong>责任范围：</strong>在适用法律允许的范围内，除本站另有明确承诺外，本站及其维护者不作额外担保，也不为读者与第三方之间的交易、账户问题或售后作赔付承诺。具体责任依法认定；本声明不排除或限制依法不得排除或限制的责任。</p>
                      <p><strong>纠错与权利反馈：</strong>请通过 <a className="underline underline-offset-2" href="https://github.com/baishi314/baishi314.github.io/issues">GitHub Issues</a> 或发邮件至 <a className="underline underline-offset-2" href="mailto:baishi3142396@163.com">baishi3142396@163.com</a>，请附上页面地址、具体条目和问题说明。涉及权利主张时请说明权利类型及依据，勿在公开 Issue 上传证件、账号凭据或其他敏感资料。本站将核实反馈，并视情况更正、补充说明、停用链接或移除内容。</p>
                    </div>
                  </details>
                </footer>
              </div>

              <div className="hidden md:block">
                <FloatingPlayer />
              </div>

              <div className="hidden md:block">
                <GlobalToolbox />
              </div>

              <div className="md:hidden block">
                <MobileBackButton />
              </div>

              {/* 隐藏手机端点击粒子 */}
              <div className="hidden md:block">
                <ClickEffect />
              </div>
            </div>

            <style suppressHydrationWarning dangerouslySetInnerHTML={{ __html: `
              @keyframes gradientMove { 
                0% { background-position: 0% 50%; } 
                50% { background-position: 100% 50%; } 
                100% { background-position: 0% 50%; } 
              }
            `}} />
          </MusicProvider>

          <div className="hidden md:block">
            <CyberCat />
          </div>

        </ThemeProvider>
      </body>
    </html>
  );
}