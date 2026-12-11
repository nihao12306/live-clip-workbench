export type WeatherScene = "sunny" | "cloudy" | "rainy" | "night";
export type WeatherPreference = "auto" | WeatherScene | "custom";

export interface CustomWallpaperConfig {
  dataUrl: string;
  theme: "light" | "dark";
}

export interface LiveWeatherInfo {
  scene: WeatherScene;
  dayScene: Exclude<WeatherScene, "night">;
  label?: string;
  fetchedAt: number;
}

const PREF_KEY = "live-clip-workbench-weather-pref-v1";
const CACHE_KEY = "live-clip-workbench-weather-cache-v1";
const CUSTOM_BG_KEY = "live-clip-workbench-custom-bg-v1";
const CACHE_TTL_MS = 3 * 60 * 60 * 1000;

export const WEATHER_PREF_LABELS: Record<WeatherPreference, string> = {
  auto: "自动随天气",
  sunny: "晴天干爽窗",
  cloudy: "阴雾薄霜窗",
  rainy: "雨天水滴窗",
  night: "夜间散景窗",
  custom: "自定义壁纸",
};

export function isNightHour(date = new Date()): boolean {
  const hour = date.getHours();
  return hour >= 19 || hour < 6;
}

export function defaultFallbackWeather(): LiveWeatherInfo {
  return {
    scene: isNightHour() ? "night" : "cloudy",
    dayScene: "cloudy",
    fetchedAt: 0,
  };
}

export function loadWeatherPreference(): WeatherPreference {
  try {
    const raw = window.localStorage.getItem(PREF_KEY);
    if (
      raw === "auto" ||
      raw === "sunny" ||
      raw === "cloudy" ||
      raw === "rainy" ||
      raw === "night" ||
      raw === "custom"
    ) {
      return raw;
    }
  } catch {
    // Ignore storage errors.
  }
  return "auto";
}

export function loadCustomWallpaper(): CustomWallpaperConfig | null {
  try {
    const raw = window.localStorage.getItem(CUSTOM_BG_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CustomWallpaperConfig;
    if (!parsed?.dataUrl) return null;
    return { dataUrl: parsed.dataUrl, theme: parsed.theme === "dark" ? "dark" : "light" };
  } catch {
    return null;
  }
}

export function saveCustomWallpaper(config: CustomWallpaperConfig | null): void {
  try {
    if (!config) window.localStorage.removeItem(CUSTOM_BG_KEY);
    else window.localStorage.setItem(CUSTOM_BG_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota errors.
  }
}

export function readWallpaperFileWithAutoTheme(file: File): Promise<CustomWallpaperConfig> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.onload = () => {
      const dataUrl = String(reader.result || "");
      const img = new Image();
      img.onerror = () => resolve({ dataUrl, theme: "light" });
      img.onload = () => {
        let isDark = false;
        try {
          const canvas = document.createElement("canvas");
          canvas.width = 32;
          canvas.height = 18;
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.drawImage(img, 0, 0, 32, 18);
            const data = ctx.getImageData(0, 0, 32, 18).data;
            let sum = 0;
            for (let i = 0; i < data.length; i += 4) {
              sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
            }
            isDark = sum / (data.length / 4) < 138;
          }
        } catch {
          isDark = false;
        }
        resolve({ dataUrl, theme: isDark ? "dark" : "light" });
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

export function saveWeatherPreference(pref: WeatherPreference): void {
  try {
    window.localStorage.setItem(PREF_KEY, pref);
  } catch {
    // Ignore storage errors.
  }
}

export function loadCachedWeather(): LiveWeatherInfo | null {
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LiveWeatherInfo;
    if (!parsed || typeof parsed.fetchedAt !== "number") return null;
    if (Date.now() - parsed.fetchedAt > CACHE_TTL_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}

function classifyWeatherCode(code: number): { dayScene: Exclude<WeatherScene, "night">; desc: string } {
  if (code === 113) return { dayScene: "sunny", desc: "晴" };
  if ([116, 119, 122].includes(code)) return { dayScene: "cloudy", desc: code === 116 ? "多云" : "阴" };
  if ([143, 248, 260].includes(code)) return { dayScene: "cloudy", desc: "雾" };
  if (
    [
      176, 179, 182, 185, 200, 227, 230, 263, 266, 281, 284, 293, 296, 299, 302,
      305, 308, 311, 314, 317, 320, 323, 326, 329, 332, 335, 338, 350, 353, 356,
      359, 362, 365, 368, 371, 374, 377, 386, 389, 392, 395,
    ].includes(code)
  ) {
    return { dayScene: "rainy", desc: code >= 323 && code <= 338 ? "雪" : "雨" };
  }
  return { dayScene: "cloudy", desc: "多云" };
}

export async function fetchLiveWeatherSilently(): Promise<LiveWeatherInfo | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 4500);
  try {
    const response = await fetch("https://wttr.in/?format=j1&lang=zh", {
      signal: controller.signal,
      cache: "no-store",
    });
    if (!response.ok) return null;
    const data = (await response.json()) as {
      current_condition?: Array<{ weatherCode?: string; temp_C?: string }>;
      nearest_area?: Array<{ areaName?: Array<{ value?: string }> }>;
    };
    const current = data.current_condition?.[0];
    if (!current) return null;
    const code = Number(current.weatherCode ?? 116);
    const temp = current.temp_C?.trim();
    const city = data.nearest_area?.[0]?.areaName?.[0]?.value?.trim();
    const { dayScene, desc } = classifyWeatherCode(Number.isFinite(code) ? code : 116);
    const night = isNightHour();
    const labelParts = [city, night ? `夜 · ${desc}` : desc, temp ? `${temp}°` : ""].filter(Boolean);
    const result: LiveWeatherInfo = {
      scene: night ? "night" : dayScene,
      dayScene,
      label: labelParts.join(" · "),
      fetchedAt: Date.now(),
    };
    try {
      window.localStorage.setItem(CACHE_KEY, JSON.stringify(result));
    } catch {
      // Ignore storage errors.
    }
    return result;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}
