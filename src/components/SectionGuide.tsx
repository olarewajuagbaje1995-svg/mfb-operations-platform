// src/components/SectionGuide.tsx
// Collapsible "Section Guide — What This Workspace Does" card placed on staff
// operational pages so every workspace is self-documenting.
import { useState } from 'react'
import { ChevronDown, ChevronUp, FileText, HelpCircle } from 'lucide-react'

type SectionGuideItem = {
  title: string
  description: string
  items: string[]
}

export default function SectionGuide({ sections }: { sections: SectionGuideItem[] }) {
  const [open, setOpen] = useState(false)

  return (
    <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
      <div
        className="flex items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 p-4 cursor-pointer select-none hover:bg-slate-100/60 transition"
        onClick={() => setOpen(!open)}
      >
        <div className="flex items-center gap-2">
          <HelpCircle className="h-5 w-5 text-muted" />
          <div>
            <h3 className="text-sm font-semibold text-navy-900">Section Guide — What This Workspace Does</h3>
            <p className="text-[10px] text-muted leading-none">Click to expand</p>
          </div>
        </div>
        {open ? (
          <ChevronUp className="h-5 w-5 text-muted" />
        ) : (
          <ChevronDown className="h-5 w-5 text-muted" />
        )}
      </div>
      {open && (
        <div className="p-4 space-y-3">
          {sections.map((section, i) => (
            <div key={i} className="space-y-1.5">
              <h4 className="text-xs font-bold text-navy-900 uppercase tracking-wider">{section.title}</h4>
              <p className="text-xs text-muted leading-relaxed">{section.description}</p>
              <ul className="list-disc list-inside text-xs text-muted space-y-1 leading-relaxed">
                {section.items.map((item, j) => (
                  <li key={j}>{item}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
