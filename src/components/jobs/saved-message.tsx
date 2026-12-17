import { Icon } from "@/components/ui/icon";

export function SavedMessage({ children, align = "center" }: { children: React.ReactNode; align?: "center" | "start" }) {
  return (
    <span className={`inline-flex ${align === "start" ? "items-start" : "items-center"} gap-1.5`}>
      <Icon name="check" size={14} />
      {children}
    </span>
  );
}
