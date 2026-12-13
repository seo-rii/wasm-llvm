module shapes
  implicit none
  type, abstract :: shape
  contains
    procedure(area_i), deferred :: area
  end type
  abstract interface
    real(8) function area_i(self)
      import shape
      class(shape), intent(in) :: self
    end function
  end interface
  type, extends(shape) :: circle
    real(8) :: r
  contains
    procedure :: area => circle_area
  end type
  type, extends(shape) :: rect
    real(8) :: w, h
  contains
    procedure :: area => rect_area
  end type
  type :: bag
    integer, allocatable :: items(:)
    character(len=:), allocatable :: name
  end type
contains
  real(8) function circle_area(self)
    class(circle), intent(in) :: self
    circle_area = 3.0d0 * self%r**2
  end function
  real(8) function rect_area(self)
    class(rect), intent(in) :: self
    rect_area = self%w * self%h
  end function
  recursive integer function fib(n) result(f)
    integer, intent(in) :: n
    if (n < 2) then
      f = n
    else
      f = fib(n - 1) + fib(n - 2)
    end if
  end function
end module

program broad
  use shapes
  implicit none
  integer :: a(6) = [5, 3, 8, 1, 9, 2], i, k
  real(8) :: x(4) = [1d0, 2d0, 3d0, 4d0], rm(2,2), y(2,2)
  real(4) :: s4(2,2)
  complex(8) :: cz(2,2)
  integer, allocatable :: p(:)
  class(shape), allocatable :: sh(:)
  type(bag) :: b1, b2
  character(len=20) :: str
  character(len=:), allocatable :: dyn
  integer(8) :: cnt, rate
  logical :: mask(6)
  mask = a > 3
  print '(A,6I3)', 'sorted? ', a
  print '(A,I0,1X,I0,1X,I0,1X,I0)', 'sum/prod/max/min ', sum(a), product(a), maxval(a), minval(a)
  print '(A,I0,1X,I0,1X,I0)', 'maxloc/minloc/findloc ', maxloc(a, 1), minloc(a, 1), findloc(a, 8, 1)
  print '(A,I0,1X,L1,1X,L1)', 'count/any/all ', count(mask), any(mask), all(mask)
  print '(A,I0)', 'sum masked ', sum(a, mask=mask)
  p = pack(a, mask)
  print '(A,*(I3))', 'pack ', p
  print '(A,*(I3))', 'cshift ', cshift(a, 2)
  print '(A,*(I3))', 'eoshift ', eoshift(a, -2)
  print '(A,*(I3))', 'spread ', spread([1, 2], 1, 2)
  print '(A,*(I3))', 'unpack ', unpack([7, 7, 7, 7], mask, 0)
  rm = reshape(x, [2, 2])
  y = matmul(rm, transpose(rm))
  print '(A,4F8.2)', 'matmul r8 ', y
  s4 = real(rm, 4)
  print '(A,4F8.2)', 'matmul r4 ', matmul(s4, s4)
  cz = cmplx(rm, -rm, 8)
  print '(A,8F8.2)', 'matmul c8 ', matmul(cz, cz)
  print '(A,F8.3,1X,F8.3)', 'dot/norm2 ', dot_product(x, x), norm2(x)
  print '(A,I0,1X,I0,1X,I0,1X,I0)', 'bits ', popcnt(255), ishftc(1, 3), iand(12, 10), ieor(12, 10)
  print '(A,I0)', 'fib ', fib(20)
  allocate (sh(2), source=[circle(r=2d0), circle(r=1d0)])
  print '(A,2F8.2)', 'poly ', (sh(i)%area(), i = 1, 2)
  deallocate (sh)
  allocate (sh(1), source=rect(w=2d0, h=5d0))
  select type (q => sh(1))
  type is (rect)
    print '(A,F6.2)', 'select type rect ', q%area()
  class default
    print *, 'other'
  end select
  b1%items = [1, 2, 3]
  b1%name = 'first'
  b2 = b1
  b2%items(1) = 99
  print '(A,3I3,1X,A)', 'deep copy ', b1%items, b1%name
  str = '  hello world '
  dyn = trim(adjustl(str)) // '!' // repeat('-', 3)
  print '(A,A,1X,I0,1X,I0,1X,I0)', 'strings ', dyn, len_trim(str), scan(str, 'o'), verify(str, ' h')
  write (str, '(I0,A,F0.2)') 42, ':', 2.5
  read (str, '(I2)') k
  print '(A,A,1X,I0)', 'internal ', trim(str), k
  do concurrent (i = 1:6)
    a(i) = a(i) * 2
  end do
  where (a > 10) a = 0
  print '(A,*(I3))', 'where ', a
  call system_clock(cnt, rate)
  print '(A,L1)', 'clock ', rate > 0
  call random_seed()
  call random_number(x)
  print '(A,L1)', 'random ', all(x >= 0 .and. x < 1)
  print '(A,A)', 'merge ', merge('yes', 'no ', a(1) == 10)
  select case (k)
  case (1:41)
    print *, 'low'
  case (42)
    print *, 'answer'
  case default
    print *, 'high'
  end select
end program
