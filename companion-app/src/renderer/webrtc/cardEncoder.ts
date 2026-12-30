/**
 * Czy karta naprawdę koduje H.264. `false` znaczy, że nie ma kodera;
 * odrzucenie, że ma, ale zawiódł. Pytać przy każdym połączeniu, żeby ponowne
 * udostępnianie sprawdziło kartę od nowa.
 */
export async function cardEncodesH264(): Promise<boolean> {
  const answer = await window.companion.cardEncodesH264()
  if (typeof answer === 'string') throw new Error(answer)
  return answer
}
