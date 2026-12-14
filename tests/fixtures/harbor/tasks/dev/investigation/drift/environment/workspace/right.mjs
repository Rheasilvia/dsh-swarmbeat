const units = (cents) => (cents >> 3) + Number((cents & 7) >= 4)

export const charge = (gross, refund) => units(gross) - units(refund)
