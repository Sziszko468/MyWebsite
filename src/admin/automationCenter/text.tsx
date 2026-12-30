import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'
import { SelectField } from '../components/form'
import { readStoredLanguage, storeLanguage } from '../automation/text'
import { useInterfaceLanguage } from '../i18n'
import { AUTOMATION_LANGUAGES, type AutomationLanguage } from '../i18n/automation'
import { centerEn, centerText, type CenterText } from '../i18n/automationCenter'

/**
 * The Automation Center's words (PROMPT 41). The screen speaks the language picked for it (Hungarian, English or Dutch); the pick is the same one the controlled automation's screen
 * remembers in the browser, so the two automation screens always speak the same language.
 */

interface Value {
  language: AutomationLanguage
  t: CenterText
  choose: (language: AutomationLanguage) => void
}

const Context = createContext<Value>({ language: 'en', t: centerEn, choose: () => undefined })

export function CenterTextProvider({ children }: { children: ReactNode }) {
  const interfaceLanguage = useInterfaceLanguage()
  const [language, setLanguage] = useState<AutomationLanguage>(() => readStoredLanguage(interfaceLanguage))
  const value = useMemo(
    () => ({
      language,
      t: centerText(language),
      choose: (next: AutomationLanguage) => {
        setLanguage(next)
        storeLanguage(next)
      },
    }),
    [language],
  )
  return <Context value={value}>{children}</Context>
}

export const useCenterText = (): CenterText => useContext(Context).t
export const useCenterLanguage = (): AutomationLanguage => useContext(Context).language

/** The language picker in the page's header. */
export function LanguagePicker() {
  const { t, language, choose } = useContext(Context)
  const names = t.language.names as Record<string, string>
  return <SelectField label={t.language.label} hint={t.language.note} value={language} onChange={(event) => choose(event.target.value as AutomationLanguage)} options={AUTOMATION_LANGUAGES.map((code) => ({ value: code, label: names[code] ?? code }))} />
}
