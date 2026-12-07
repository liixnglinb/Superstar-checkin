let port = 3456
let token = ''
export const currentConnection = () => ({ port, token })
export function setTimetableConnection(value: number, secret: string) {
  port = value
  token = secret
}
