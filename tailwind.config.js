// tailwind.config.js
module.exports = {
  // هنا نقلو لـ Tailwind ثبت في كل ملفات الـ tsx والـ ts وسط الفولدرات هاذم
  content: [
    "./app/**/*.{ts,tsx}",
    "./components/**/*.{ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        'pure-black': '#000000',
        'visio-blue': '#0066FF',
        'visio-green': '#00C853',
        'visio-red': '#E50914',
        'dark-gray': '#1A1A1A',
        'border-gray': '#333333',
        'vg-blue': '#0066FF',
        'vg-dark-gray': '#121212',
        'vg-black': '#000000',
        'vg-white': '#FFFFFF',
        'vg-green': '#00C853',
        'vg-blue': '#0066FF',
        'vg-red': '#E50914',
        'vg-dark-gray': '#121212',
        'vg-gray-800': '#2D2D2D',
        'vg-gray-700': '#404040',
        'vg-yellow': '#FFD600',
        'dark-gray': '#1A1A1A',
        'input-bg': '#121212',
        'card-bg': '#0F0F0F',
      },
      boxShadow: {
        'neon-blue': '0 0 15px rgba(0, 102, 255, 0.5)',
        'neon-green': '0 0 15px rgba(0, 200, 83, 0.5)',
        'card-glow': '0 4px 20px rgba(0, 0, 0, 0.5)',
        'heavy-glow': '0 0 25px rgba(0, 102, 255, 0.3)',
      },
      borderRadius: {
        '3xl': '32px', // Pour l'effet très arrondi du design
      },
    },
  },
  plugins: [],
}