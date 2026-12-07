import { useCallback, useRef } from 'react'
import { mayMeasure } from '../analytics/consent'
import type { FormId } from '../analytics/events'
import { track } from '../analytics/tracker'

/**
 * Reports once that a visitor began a form (PROMPT 39): put the returned function on the form's `onInputCapture` and `onChangeCapture`. Only which form is said,
 * never what was typed or chosen. A start before the visitor agreed to measurement is not remembered as reported, so a later change can still report it.
 */
export function useFormStart(form: FormId): () => void {
  const reported = useRef(false)
  return useCallback(() => {
    if (reported.current || !mayMeasure()) return
    reported.current = true
    track('form_started', { form })
  }, [form])
}
