import { geologica } from "@/app/components/brand-font";

// The wizard's chrome wears the Claudia brand (Geologica, Velvet Plum: .sm-brand in app/globals.css). Venue templates keep their own faces.
export default function NewLayout({ children }: LayoutProps<"/new">) {
  return <div className={`sm-brand ${geologica.variable} flex min-h-dvh flex-1 flex-col`}>{children}</div>;
}
