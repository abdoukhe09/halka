import type { Gender } from "./types";

export const palettes: Record<Gender, {
  accent: string;
  accentPressed: string;
  background: string;
  border: string;
  muted: string;
  surface: string;
  text: string;
  tint: string;
}> = {
  male: {
    accent: "#1769AA",
    accentPressed: "#0D4F85",
    background: "#F3F8FC",
    border: "#D5E4F0",
    muted: "#587184",
    surface: "#FFFFFF",
    text: "#173246",
    tint: "#E6F1F9",
  },
  female: {
    accent: "#7040A0",
    accentPressed: "#563078",
    background: "#F8F5FB",
    border: "#E5D9EF",
    muted: "#74617F",
    surface: "#FFFFFF",
    text: "#352642",
    tint: "#F0E8F7",
  },
};

export type Palette = (typeof palettes)[Gender];
