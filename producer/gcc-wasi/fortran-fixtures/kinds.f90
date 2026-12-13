program kinds
  use, intrinsic :: iso_fortran_env, only: int64, real32, real64, real128
  implicit none
  real(real128) :: q
  real(real32) :: f
  integer(int64) :: big
  complex(real64) :: z
  character(len=10) :: word
  q = sqrt(2.0_real128)
  f = 1.5_real32
  big = huge(big)
  z = cmplx(3.0d0, 4.0d0, kind=real64)
  word = 'Fortran'
  print '(A,F40.33)', 'sqrt2_q=', q
  print '(A,ES15.7)', 'f=', f
  print '(A,I0)', 'big=', big
  print '(A,F8.3)', 'abs(z)=', abs(z)
  print '(A,A,A)', '[', trim(word), ']'
  print '(A,I0)', 'index=', index(word, 'tr')
  print *, 'list:', 1, 2.5d0, .true., 'x'
end program kinds
