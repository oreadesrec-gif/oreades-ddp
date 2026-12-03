const P: Record<string, string> = {
  play: 'M7 4.5v15l13-7.5z',
  pause: 'M6 4.5h4.5v15H6zM13.5 4.5H18v15h-4.5z',
  prev: 'M5 5h2.5v14H5zM20 5v14L9 12z',
  next: 'M16.5 5H19v14h-2.5zM4 5v14l11-7z',
  plus: 'M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z',
  minus: 'M5 11h14v2H5z',
  close: 'M6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12 19 6.4 17.6 5 12 10.6z',
  check: 'M9.5 16.2 5.3 12l-1.4 1.4 5.6 5.6 11-11-1.4-1.4z',
  warn: 'M12 3 1.5 21h21zM11 10h2v5h-2zm0 7h2v2h-2z',
  fail: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm4.3 12.9-1.4 1.4L12 13.4l-2.9 2.9-1.4-1.4 2.9-2.9-2.9-2.9 1.4-1.4 2.9 2.9 2.9-2.9 1.4 1.4-2.9 2.9z',
  info: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-1 5h2v2h-2zm0 4h2v6h-2z',
  question: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 16h-2v-2h2zm1.6-6.9c-.9.8-1.6 1.3-1.6 2.9h-2c0-2.3 1-3.200 1.9-4 .7-.6 1.100-1 1.100-1.700a2 2 0 0 0-4 0H8a4 4 0 0 1 8 0c0 1.300-.7 2.100-1.400 2.800z',
  folder: 'M3 5h7l2 2h9v12H3z',
  file: 'M6 2h8l5 5v15H6zM13 3.500V8h4.500z',
  volume: 'M4 9v6h4l5 4V5L8 9zM15.500 8.500a5 5 0 0 1 0 7l1.400 1.400a7 7 0 0 0 0-9.800z',
  chevron: 'M7 9.500 12 14.500l5-5',
  download: 'M11 4h2v8l3-3 1.400 1.400L12 15.800l-5.400-5.400L8 9l3 3zM5 18h14v2H5z',
  trash: 'M9 3h6l1 2h4v2H4V5h4zM6 9h12l-1 12H7z',
  transition: 'M3 6h2v12H3zM7 11h8.200l-3.100-3.100 1.400-1.400L19 12l-5.500 5.500-1.400-1.400 3.100-3.100H7zM19 6h2v12h-2z',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  lock: 'M7 10V7a5 5 0 0 1 10 0v3h1.5v11h-13V10zm2 0h6V7a3 3 0 0 0-6 0z',
  share: 'M11 3.8 6.7 8.100l1.400 1.400L11 6.600V16h2V6.600l2.900 2.900 1.400-1.400L13 3.800l-1-1zM5 13v7h14v-7h-2v5H7v-5z',
  copy: 'M8 3h11v13h-2V5H8zM5 7h10v14H5zm2 2v10h6V9z',
  edit: 'M4 17.200V20h2.800l9.900-9.900-2.800-2.800zM19.700 7.100a1 1 0 0 0 0-1.400l-1.400-1.400a1 1 0 0 0-1.400 0l-1.400 1.400 2.800 2.800z',
};
export function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const stroke = name === 'chevron';
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill={stroke ? 'none' : 'currentColor'} stroke={stroke ? 'currentColor' : 'none'} strokeWidth={2}>
      <path d={P[name]} />
    </svg>
  );
}
