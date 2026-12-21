import { geologica } from "@/app/components/brand-font";

// The owner's dashboard wears the Claudia brand (Geologica, Velvet Plum, Warm Ivory): .cl-owner in app/globals.css.
export default function OwnerLayout({ children }: LayoutProps<"/dashboard">) {
  return <div className={`cl-owner ${geologica.variable} flex min-h-dvh flex-1 flex-col`}>{children}</div>;
}
