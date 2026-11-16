/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        // Cold modern color palette
        claude: {
          // Light mode colors
          bg: '#F8F9FB',              // Cool gray-white background
          surface: '#FFFFFF',          // Cards, inputs
          surfaceHover: '#F0F1F4',     // Hover state
          surfaceMuted: '#F3F4F6',     // Subtle area distinction
          surfaceInset: '#EBEDF0',     // Inset areas (e.g., input inner)
          border: '#E0E2E7',           // Default border
          borderLight: '#EBEDF0',      // Subtle dividers
          text: '#1A1D23',             // Primary text, near-black
          textSecondary: '#6B7280',    // Secondary text
          // Dark mode colors
          darkBg: '#0F1117',           // Dark background, near-black
          darkSurface: '#1A1D27',      // Dark cards
          darkSurfaceHover: '#242830', // Dark hover
          darkSurfaceMuted: '#151820', // Subtle dark area
          darkSurfaceInset: '#0C0E14', // Dark inset areas
          darkBorder: '#2A2E38',       // Dark borders
          darkBorderLight: '#1F232B',  // Subtle dark dividers
          darkText: '#E4E5E9',         // Dark primary text
          darkTextSecondary: '#8B8FA3', // Dark secondary text
          // Accent (tech blue)
          accent: '#3B82F6',           // Blue primary
          accentHover: '#2563EB',      // Blue hover
          accentLight: '#60A5FA',      // Light blue for badges
          accentMuted: 'rgba(59,130,246,0.10)', // Very faint blue background
          // Voice mode colors
          voiceRecording: '#EF4444',   // Recording indicator
          voiceListening: '#3B82F6',   // Listening/ASR indicator
          voiceSpeaking: '#10B981',    // TTS speaking indicator
          voiceSilent: '#6B7280',      // Silent mode indicator
          // Trae IDE 风格 - 智能绿强调色
          intelligent: '#00D084',       // 智能绿 - 主强调色
          intelligentMuted: 'rgba(0,208,132,0.12)', // 智能绿背景
          // 代码块背景（双主题恒暗，与 oneDark 高亮主题一致）
          codeBlock: '#282c34',
        },
        primary: {
          DEFAULT: '#3B82F6',
          dark: '#2563EB'
        },
        secondary: {
          DEFAULT: '#6B7280',
          dark: '#2A2E38'
        },
        // Status colors
        success: '#10B981',
        warning: '#F59E0B',
        error: '#EF4444',
        info: '#3B82F6',
      },
      // Trae IDE 风格圆角 - 统一增大
      borderRadius: {
        none: '0',
        sm: '6px',
        DEFAULT: '8px',
        md: '10px',
        lg: '12px',
        xl: '16px',
        '2xl': '20px',
        full: '9999px',
      },
      boxShadow: {
        // Trae 风格 - 柔和弥散阴影
        subtle: '0 1px 2px rgba(0,0,0,0.04)',
        card: '0 2px 8px rgba(0,0,0,0.06), 0 1px 2px rgba(0,0,0,0.04)',
        elevated: '0 4px 16px rgba(0,0,0,0.08), 0 2px 4px rgba(0,0,0,0.04)',
        modal: '0 8px 32px rgba(0,0,0,0.12), 0 4px 8px rgba(0,0,0,0.06)',
        popover: '0 6px 24px rgba(0,0,0,0.1), 0 2px 6px rgba(0,0,0,0.04)',
        'glow-accent': '0 0 20px rgba(59,130,246,0.15)',
        'glow-intelligent': '0 0 20px rgba(0,208,132,0.2)',
        // 玻璃拟态阴影
        glass: '0 8px 32px rgba(0,0,0,0.12), inset 0 1px 0 rgba(255,255,255,0.1)',
      },
      keyframes: {
        'fade-in': {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        'fade-in-up': {
          '0%': { opacity: '0', transform: 'translateY(8px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        'fade-in-down': {
          '0%': { opacity: '0', transform: 'translateY(-8px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        'scale-in': {
          '0%': { opacity: '0', transform: 'scale(0.95)' },
          '100%': { opacity: '1', transform: 'scale(1)' },
        },
        shimmer: {
          '0%': { transform: 'translateX(-100%)' },
          '100%': { transform: 'translateX(100%)' },
        },
        'slide-up-in': {
          '0%': { opacity: '0', transform: 'translateY(12px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        'slide-in-from-top': {
          '0%': { opacity: '0', transform: 'translateY(-20px) scale(0.95)' },
          '100%': { opacity: '1', transform: 'translateY(0) scale(1)' },
        },
        'slide-out-to-top': {
          '0%': { opacity: '1', transform: 'translateY(0) scale(1)' },
          '100%': { opacity: '0', transform: 'translateY(-20px) scale(0.95)' },
        },
        wave: {
          '0%, 100%': { height: '4px', opacity: '0.6' },
          '50%': { height: '16px', opacity: '1' },
        },
      },
      animation: {
        'fade-in': 'fade-in 0.2s ease-out',
        'fade-in-up': 'fade-in-up 0.25s ease-out',
        'fade-in-down': 'fade-in-down 0.2s ease-out',
        'scale-in': 'scale-in 0.2s ease-out',
        shimmer: 'shimmer 1.5s infinite',
        'slide-up-in': 'slide-up-in 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
        'slide-in-from-top': 'slide-in-from-top 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
        'slide-out-to-top': 'slide-out-to-top 0.2s cubic-bezier(0.4, 0, 0.2, 1)',
        wave: 'wave 1s ease-in-out infinite',
      },
      transitionTimingFunction: {
        smooth: 'cubic-bezier(0.4, 0, 0.2, 1)',
      },
      fontFamily: {
        // 中文优先 + 系统字体回退
        sans: [
          "'PingFang SC'",           // macOS 中文
          "'Microsoft YaHei'",       // Windows 中文
          "'Noto Sans SC'",          // Google 中文字体
          "'Helvetica Neue'",        // macOS 补充
          '-apple-system',
          'BlinkMacSystemFont',
          "'Segoe UI'",
          'Roboto',
          'sans-serif'
        ],
        // 代码字体 - JetBrains Mono 支持连字
        mono: [
          "'JetBrains Mono'",
          "'Fira Code'",
          "'SF Mono'",
          'Consolas',
          'monospace'
        ],
      },
      typography: {
        DEFAULT: {
          css: {
            color: '#1A1D23',
            a: {
              color: '#3B82F6',
              '&:hover': {
                color: '#2563EB',
              },
            },
            code: {
              color: '#1A1D23',
              backgroundColor: 'rgba(224, 226, 231, 0.5)',
              padding: '0.2em 0.4em',
              borderRadius: '0.25rem',
              fontWeight: '400',
            },
            'code::before': {
              content: '""',
            },
            'code::after': {
              content: '""',
            },
            pre: {
              backgroundColor: '#F0F1F4',
              color: '#1A1D23',
              padding: '1em',
              borderRadius: '0.75rem',
              overflowX: 'auto',
            },
            blockquote: {
              borderLeftColor: '#3B82F6',
              color: '#6B7280',
            },
            h1: {
              color: '#1A1D23',
            },
            h2: {
              color: '#1A1D23',
            },
            h3: {
              color: '#1A1D23',
            },
            h4: {
              color: '#1A1D23',
            },
            strong: {
              color: '#1A1D23',
            },
          },
        },
        dark: {
          css: {
            color: '#E4E5E9',
            a: {
              color: '#60A5FA',
              '&:hover': {
                color: '#93BBFD',
              },
            },
            code: {
              color: '#E4E5E9',
              backgroundColor: 'rgba(42, 46, 56, 0.5)',
              padding: '0.2em 0.4em',
              borderRadius: '0.25rem',
              fontWeight: '400',
            },
            pre: {
              backgroundColor: '#1A1D27',
              color: '#E4E5E9',
              padding: '1em',
              borderRadius: '0.75rem',
              overflowX: 'auto',
            },
            blockquote: {
              borderLeftColor: '#3B82F6',
              color: '#8B8FA3',
            },
            h1: {
              color: '#E4E5E9',
            },
            h2: {
              color: '#E4E5E9',
            },
            h3: {
              color: '#E4E5E9',
            },
            h4: {
              color: '#E4E5E9',
            },
            strong: {
              color: '#E4E5E9',
            },
          },
        },
      },
    },
  },
  plugins: [
    require('@tailwindcss/typography'),
  ],
}
