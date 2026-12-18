import Link from "next/link";
import CurrentYear from "@/components/CurrentYear";
import { CUTOFF_YEAR } from "@/lib/dataYear";
import { BOOKINGS_ENABLED } from "@/lib/features";

const footerColumns = [
  {
    heading: "Tools",
    links: [
      { label: "College Predictor", href: "/predictor" },
      { label: "Cutoff Explorer", href: "/cutoffs" },
    ],
  },
  {
    heading: "Learn",
    links: [
      { label: "Admission Guides", href: "/guides" },
      { label: "Resources", href: "/resources" },
    ],
  },
  {
    heading: "Connect",
    links: [
      ...(BOOKINGS_ENABLED ? [{ label: "Book a Session", href: "/book" }] : []),
      { label: "Latest Updates", href: "/updates" },
      { label: "Contact Us", href: "mailto:contact@cethub.in" },
    ],
  },
  {
    heading: "About",
    links: [
      { label: "Privacy Policy", href: "/privacy" },
      { label: "Terms of Service", href: "/terms" },
    ],
  },
];

export default function Footer() {
  return (
    <footer
      style={{
        background: "var(--slate-900)",
        borderTop: "1px solid var(--slate-800)",
      }}
    >
      <div className="max-w-7xl mx-auto px-6 lg:px-8 pt-16 pb-10">
        {/* Top: Brand + Columns */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-8 lg:gap-12 mb-12">
          {/* Brand */}
          <div className="col-span-2 sm:col-span-4 lg:col-span-1 mb-4 lg:mb-0">
            <div className="flex items-center gap-2.5 mb-4">
              <img src="/new-logo.png" alt="CET Hub" width={36} height={36} className="w-9 h-9" />
              <span className="text-lg font-bold text-white tracking-tight">
                CET<span style={{ color: "var(--primary-400)" }}>Hub</span>
              </span>
            </div>
            <p className="text-sm leading-relaxed max-w-xs" style={{ color: "var(--slate-400)" }}>
              Helping MHT-CET aspirants make data-driven admission decisions with
              real cutoff data and expert guidance.
            </p>
          </div>

          {/* Link Columns */}
          {footerColumns.map((col) => (
            <div key={col.heading}>
              <h2
                className="text-xs font-bold uppercase tracking-widest mb-4"
                style={{ color: "var(--slate-300)" }}
              >
                {col.heading}
              </h2>
              <ul className="space-y-2.5">
                {col.links.map((link) => (
                  <li key={link.href}>
                    <Link
                      href={link.href}
                      className="text-sm transition-colors duration-200"
                      style={{ color: "var(--slate-300)" }}
                      onMouseEnter={(e) =>
                        (e.currentTarget.style.color = "var(--primary-400)")
                      }
                      onMouseLeave={(e) =>
                        (e.currentTarget.style.color = "var(--slate-300)")
                      }
                    >
                      {link.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        {/* Bottom bar */}
        <div
          className="pt-8 flex flex-col sm:flex-row items-center justify-between gap-4"
          style={{ borderTop: "1px solid var(--slate-800)" }}
        >
          <p className="text-sm font-medium" style={{ color: "var(--slate-300)" }}>
            © <CurrentYear />{" "}
            <span style={{ color: "var(--primary-400)" }}>CETHub</span>
            . All rights reserved.
          </p>
          <p className="text-xs" style={{ color: "var(--slate-400)" }}>
            Powered by official {CUTOFF_YEAR} Maharashtra CAP data
          </p>
        </div>
      </div>
    </footer>
  );
}
